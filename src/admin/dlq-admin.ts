import * as amqp from 'amqplib';
import {
  ATTEMPT_HEADER,
  ORIGINAL_MESSAGE_ID_HEADER,
  RETRY_QUEUE_HEADER,
} from '../indexer/infrastructure/amqp/amqp-retry.publisher';
import {
  AMQP_TOPOLOGY,
  declareTopology,
} from '../indexer/infrastructure/amqp/amqp.topology';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';

export const DEFAULT_DLQ_PEEK_LIMIT = 10;
export const DEFAULT_DLQ_REDRIVE_LIMIT = 100;

export interface DlqMessageInfo {
  messageId: string | null;
  jobId: string | null;
  attempt: number;
  redelivered: boolean;
  routingKey: string;
}

export interface DlqListResult {
  queue: string;
  depth: number;
  messages: DlqMessageInfo[];
}

export interface DlqRedriveResult {
  queue: string;
  redriven: number;
  messages: DlqMessageInfo[];
}

function toMessageInfo(msg: amqp.GetMessage): DlqMessageInfo {
  let jobId: string | null = null;

  try {
    const parsed = JSON.parse(msg.content.toString()) as {
      job_id?: unknown;
    };

    if (typeof parsed.job_id === 'string') {
      jobId = parsed.job_id;
    }
  } catch {
    jobId = null;
  }

  const rawAttempt = msg.properties.headers?.[ATTEMPT_HEADER];
  const attempt =
    typeof rawAttempt === 'number' ? rawAttempt : Number(rawAttempt);

  return {
    messageId: msg.properties.messageId ?? null,
    jobId,
    attempt: Number.isInteger(attempt) && attempt >= 1 ? attempt : 1,
    redelivered: msg.fields.redelivered,
    routingKey: msg.fields.routingKey,
  };
}

/**
 * Inspecciona la DLQ sin consumirla: toma los mensajes con get, los
 * reporta y los devuelve con nack requeue en orden inverso.
 */
export async function peekDlqMessages(
  channel: amqp.Channel,
  limit: number,
): Promise<DlqMessageInfo[]> {
  const collected: amqp.GetMessage[] = [];

  try {
    for (let index = 0; index < limit; index += 1) {
      const msg = await channel.get(AMQP_TOPOLOGY.deadLetterQueue, {
        noAck: false,
      });

      if (!msg) {
        break;
      }

      collected.push(msg);
    }

    return collected.map(toMessageInfo);
  } finally {
    for (const msg of [...collected].reverse()) {
      channel.nack(msg, false, true);
    }
  }
}

function sendToQueueWithConfirm(
  channel: amqp.ConfirmChannel,
  queue: string,
  content: Buffer,
  options: amqp.Options.Publish,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const finish = (error: unknown): void => {
      if (settled) {
        return;
      }

      settled = true;

      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }

      resolve();
    };

    try {
      channel.sendToQueue(queue, content, options, (error) =>
        finish(error ?? undefined),
      );
    } catch (error) {
      finish(error);
    }
  });
}

/**
 * Reencola mensajes de la DLQ hacia la cola de retry inicial: al vencer
 * su TTL (5 s) el DLX los devuelve a ocr.events con la routing key
 * original y reingresan a search.indexing como entregas frescas. El
 * contador de intentos se reinicia a 1 para dar el presupuesto completo
 * de reintentos tras corregir la causa raiz. Homologo a redrive-dlq de
 * ocr-service (src/admin/dlq-redrive.ts).
 */
export async function redriveDlqMessages(
  channel: amqp.ConfirmChannel,
  limit: number,
): Promise<DlqMessageInfo[]> {
  const moved: DlqMessageInfo[] = [];

  for (let index = 0; index < limit; index += 1) {
    const msg = await channel.get(AMQP_TOPOLOGY.deadLetterQueue, {
      noAck: false,
    });

    if (!msg) {
      break;
    }

    await sendToQueueWithConfirm(
      channel,
      AMQP_TOPOLOGY.retryQueue,
      msg.content,
      {
        persistent: true,
        contentType: msg.properties.contentType ?? 'application/json',
        contentEncoding: msg.properties.contentEncoding,
        messageId: msg.properties.messageId,
        correlationId: msg.properties.correlationId,
        type: msg.properties.type,
        timestamp: msg.properties.timestamp,
        appId: msg.properties.appId,
        userId: msg.properties.userId,
        headers: {
          ...(msg.properties.headers ?? {}),
          [ATTEMPT_HEADER]: 1,
          [ORIGINAL_MESSAGE_ID_HEADER]:
            msg.properties.headers?.[ORIGINAL_MESSAGE_ID_HEADER] ??
            msg.properties.messageId,
          [RETRY_QUEUE_HEADER]: AMQP_TOPOLOGY.retryQueue,
        },
      },
    );
    channel.ack(msg);
    moved.push(toMessageInfo(msg));
  }

  return moved;
}

export class DlqAdmin {
  async list(limit: number = DEFAULT_DLQ_PEEK_LIMIT): Promise<DlqListResult> {
    const connection = await amqp.connect(validateRabbitMqConfig().url);

    try {
      const channel = await connection.createChannel();

      try {
        await declareTopology(channel);

        const { queue, messageCount } = await channel.checkQueue(
          AMQP_TOPOLOGY.deadLetterQueue,
        );
        const messages = await peekDlqMessages(channel, limit);

        return { queue, depth: messageCount, messages };
      } finally {
        await channel.close();
      }
    } finally {
      await connection.close();
    }
  }

  async redrive(
    limit: number = DEFAULT_DLQ_REDRIVE_LIMIT,
  ): Promise<DlqRedriveResult> {
    const connection = await amqp.connect(validateRabbitMqConfig().url);

    try {
      const channel = await connection.createConfirmChannel();

      try {
        await declareTopology(channel);

        const { queue } = await channel.checkQueue(
          AMQP_TOPOLOGY.deadLetterQueue,
        );
        const messages = await redriveDlqMessages(channel, limit);

        return { queue, redriven: messages.length, messages };
      } finally {
        await channel.close();
      }
    } finally {
      await connection.close();
    }
  }
}
