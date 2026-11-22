import type { ConsumeMessage } from 'amqplib';
import type { OcrCompletedEvent } from '../../../search/domain/types/search.types';
import {
  OCR_COMPLETED_EVENT_TYPE,
  OCR_COMPLETED_SCHEMA_VERSION,
  OcrCompletedContractError,
  parseOcrCompletedBody,
} from '../../../search/domain/validators/ocr-completed-body.validator';
import { AMQP_TOPOLOGY } from './amqp.topology';
import { PoisonMessageError } from './poison-message.error';

export const OCR_COMPLETED_TYPE = OCR_COMPLETED_EVENT_TYPE;
export { OCR_COMPLETED_SCHEMA_VERSION };

export interface ParsedOcrCompletedMessage {
  event: OcrCompletedEvent;
  messageId: string;
}

export function parseOcrCompletedMessage(
  message: ConsumeMessage,
): ParsedOcrCompletedMessage {
  const messageId = message.properties.messageId;

  if (typeof messageId !== 'string' || messageId.trim().length === 0) {
    throw new PoisonMessageError('AMQP messageId is required');
  }

  if (message.properties.type !== OCR_COMPLETED_TYPE) {
    throw new PoisonMessageError(
      `AMQP type must be ${OCR_COMPLETED_TYPE}`,
    );
  }

  const schemaVersion = message.properties.headers?.['x-schema-version'];

  if (schemaVersion !== OCR_COMPLETED_SCHEMA_VERSION) {
    throw new PoisonMessageError(
      `AMQP x-schema-version header must be ${OCR_COMPLETED_SCHEMA_VERSION}`,
    );
  }

  if (message.fields.routingKey !== AMQP_TOPOLOGY.completedRoutingKey) {
    throw new PoisonMessageError(
      `AMQP routing key must be ${AMQP_TOPOLOGY.completedRoutingKey}`,
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(message.content.toString('utf8'));
  } catch {
    throw new PoisonMessageError('AMQP body must be valid JSON');
  }

  try {
    return {
      event: parseOcrCompletedBody(parsed, {
        eventId: messageId,
        occurredAt: resolveOccurredAt(message.properties.timestamp),
      }),
      messageId,
    };
  } catch (error) {
    if (error instanceof OcrCompletedContractError) {
      throw new PoisonMessageError(error.message);
    }

    throw error;
  }
}

function resolveOccurredAt(timestamp: number | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return new Date().toISOString();
  }

  // AMQP 0-9-1 define timestamp en segundos desde epoch.
  return new Date(timestamp * 1000).toISOString();
}
