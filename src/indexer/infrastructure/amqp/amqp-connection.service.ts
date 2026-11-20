import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as amqp from 'amqplib';
import {
  RABBITMQ_CONFIG,
  RabbitMqConfig,
} from '../../../shared/config/rabbitmq.config';
import { JsonLogger } from '../../../shared/logging/json.logger';
import { declareTopology } from './amqp.topology';

const CONNECT_TIMEOUT_MS = 5000;

export function maskAmqpUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);

    if (url.username.length > 0 || url.password.length > 0) {
      url.username = '***';
      url.password = '***';
    }

    return url.toString();
  } catch {
    return '<invalid-amqp-url>';
  }
}

@Injectable()
export class AmqpConnectionService implements OnModuleInit, OnModuleDestroy {
  private connection: amqp.ChannelModel | null = null;
  private channel: amqp.ConfirmChannel | null = null;
  private initPromise: Promise<void> | null = null;
  private closePromise: Promise<void> | null = null;
  private readonly drainHandlers: Array<() => Promise<void>> = [];

  constructor(
    @Inject(RABBITMQ_CONFIG) private readonly config: RabbitMqConfig,
    private readonly logger: JsonLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureConnected();
  }

  ensureConnected(): Promise<void> {
    if (this.initPromise === null) {
      this.initPromise = this.connect();
    }

    return this.initPromise;
  }

  registerDrainHandler(handler: () => Promise<void>): void {
    this.drainHandlers.push(handler);
  }

  getChannel(): amqp.ConfirmChannel {
    if (this.channel === null) {
      throw new Error('RabbitMQ channel is not initialized');
    }

    return this.channel;
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  close(): Promise<void> {
    if (this.closePromise === null) {
      this.closePromise = this.doClose();
    }

    return this.closePromise;
  }

  private async doClose(): Promise<void> {
    await this.initPromise?.catch(() => undefined);

    const handlers = this.drainHandlers.splice(0);

    for (const handler of handlers) {
      await handler().catch((error: unknown) => {
        this.logger.warn(
          `AMQP drain handler failed: ${this.describeError(error)}`,
          'AmqpConnectionService',
        );
      });
    }

    const channel = this.channel;
    const connection = this.connection;

    this.channel = null;
    this.connection = null;

    if (channel !== null) {
      await channel.close().catch((error: unknown) => {
        this.logger.warn(
          `Failed to close RabbitMQ channel: ${this.describeError(error)}`,
          'AmqpConnectionService',
        );
      });
    }

    if (connection !== null) {
      await connection.close().catch((error: unknown) => {
        this.logger.warn(
          `Failed to close RabbitMQ connection: ${this.describeError(error)}`,
          'AmqpConnectionService',
        );
      });
    }

    if (channel !== null || connection !== null) {
      this.logger.log(
        'RabbitMQ channel and connection closed',
        'AmqpConnectionService',
      );
    }
  }

  private async connect(): Promise<void> {
    const maskedUrl = maskAmqpUrl(this.config.url);

    this.logger.log(
      `Connecting to RabbitMQ at ${maskedUrl}`,
      'AmqpConnectionService',
    );

    let connection: amqp.ChannelModel;

    try {
      connection = await amqp.connect(this.config.url, {
        timeout: CONNECT_TIMEOUT_MS,
      });
    } catch (error) {
      const message = `RabbitMQ connection failed for ${maskedUrl}: ${this.describeError(error)}`;
      this.logger.error(message, 'AmqpConnectionService');
      throw new Error(message);
    }

    connection.on('error', (error) => {
      this.logger.error(
        `RabbitMQ connection error: ${this.describeError(error)}`,
        'AmqpConnectionService',
      );
    });

    try {
      const channel = await connection.createConfirmChannel();

      channel.on('error', (error) => {
        this.logger.error(
          `RabbitMQ channel error: ${this.describeError(error)}`,
          'AmqpConnectionService',
        );
      });

      await declareTopology(channel);

      this.connection = connection;
      this.channel = channel;

      this.logger.log(
        `RabbitMQ topology declared for ${maskedUrl}`,
        'AmqpConnectionService',
      );
    } catch (error) {
      await connection.close().catch(() => undefined);

      const message = `RabbitMQ initialization failed for ${maskedUrl}: ${this.describeError(error)}`;
      this.logger.error(message, 'AmqpConnectionService');
      throw new Error(message);
    }
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
