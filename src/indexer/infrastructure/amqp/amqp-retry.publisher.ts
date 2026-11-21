import { Injectable } from '@nestjs/common';
import type * as amqp from 'amqplib';
import { JsonLogger } from '../../../shared/logging/json.logger';
import { AmqpConnectionService } from './amqp-connection.service';

export const ATTEMPT_HEADER = 'x-attempt';
export const ORIGINAL_MESSAGE_ID_HEADER = 'x-original-message-id';
export const RETRY_QUEUE_HEADER = 'x-retry-queue';

/**
 * Republica el mensaje original en la cola de retry del siguiente
 * intento y espera la confirmacion del broker. El consumidor solo ACK
 * el mensaje original despues de esta confirmacion. Si la publicacion
 * falla, el mensaje original no se pierde: el consumidor lo devuelve a
 * la cola principal con nack requeue.
 */
@Injectable()
export class AmqpRetryPublisher {
  constructor(
    private readonly connectionService: AmqpConnectionService,
    private readonly logger: JsonLogger,
  ) {}

  async publishRetry(
    message: amqp.ConsumeMessage,
    queue: string,
    attempt: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(attempt) || attempt < 1) {
      throw new Error(`Invalid retry attempt: ${attempt}`);
    }

    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      [ATTEMPT_HEADER]: attempt,
      [ORIGINAL_MESSAGE_ID_HEADER]: message.properties.messageId,
      [RETRY_QUEUE_HEADER]: queue,
    };

    const options: amqp.Options.Publish = {
      persistent: true,
      contentType: message.properties.contentType ?? 'application/json',
      contentEncoding: message.properties.contentEncoding,
      messageId: message.properties.messageId,
      correlationId: message.properties.correlationId,
      type: message.properties.type,
      timestamp: message.properties.timestamp,
      appId: message.properties.appId,
      userId: message.properties.userId,
      headers,
    };

    await new Promise<void>((resolve, reject) => {
      try {
        this.connectionService.getChannel().sendToQueue(
          queue,
          message.content,
          options,
          (error: Error | null) => {
            if (error) {
              reject(error);
              return;
            }

            resolve();
          },
        );
      } catch (error) {
        reject(error);
      }
    });

    this.logger.log(
      `Retry message ${message.properties.messageId} published to ${queue} with attempt ${attempt}`,
      'AmqpRetryPublisher',
    );
  }
}
