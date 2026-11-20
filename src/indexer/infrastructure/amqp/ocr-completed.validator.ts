import type { ConsumeMessage } from 'amqplib';
import type { OcrCompletedEvent } from '../../../search/domain/types/search.types';
import { AMQP_TOPOLOGY } from './amqp.topology';
import { PoisonMessageError } from './poison-message.error';

export const OCR_COMPLETED_TYPE = 'OcrCompleted';
export const OCR_COMPLETED_SCHEMA_VERSION = 1;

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

  return {
    event: parseOcrCompletedEvent(parsed),
    messageId,
  };
}

function parseOcrCompletedEvent(value: unknown): OcrCompletedEvent {
  const event = asObject(value, 'body');

  requireNonEmptyString(event.event_id, 'event_id');

  if (event.event_type !== OCR_COMPLETED_TYPE) {
    throw new PoisonMessageError(
      `event_type must be ${OCR_COMPLETED_TYPE}`,
    );
  }

  requireNonEmptyString(event.occurred_at, 'occurred_at');
  requireNonEmptyString(event.correlation_id, 'correlation_id');

  const payload = asObject(event.payload, 'payload');

  requireNonEmptyString(payload.job_id, 'payload.job_id');
  requireNonEmptyString(
    payload.external_reference,
    'payload.external_reference',
  );

  if (typeof payload.text !== 'string') {
    throw new PoisonMessageError('payload.text must be a string');
  }

  requireNonEmptyString(payload.language, 'payload.language');

  if (
    typeof payload.page_count !== 'number' ||
    !Number.isInteger(payload.page_count) ||
    payload.page_count < 0
  ) {
    throw new PoisonMessageError(
      'payload.page_count must be a non-negative integer',
    );
  }

  requireNonEmptyString(payload.result_ref, 'payload.result_ref');

  if (payload.created_at !== undefined) {
    requireNonEmptyString(payload.created_at, 'payload.created_at');
  }

  if (payload.metadata !== undefined) {
    validateMetadata(payload.metadata);
  }

  return value as OcrCompletedEvent;
}

function validateMetadata(value: unknown): void {
  const metadata = asObject(value, 'payload.metadata');

  optionalString(metadata.title, 'payload.metadata.title');
  optionalString(metadata.correspondent, 'payload.metadata.correspondent');
  optionalString(metadata.document_type, 'payload.metadata.document_type');

  if (metadata.tags !== undefined) {
    if (
      !Array.isArray(metadata.tags) ||
      metadata.tags.some((tag) => typeof tag !== 'string')
    ) {
      throw new PoisonMessageError(
        'payload.metadata.tags must be an array of strings',
      );
    }
  }

  if (metadata.permissions !== undefined) {
    validatePermissions(metadata.permissions);
  }
}

function validatePermissions(value: unknown): void {
  const permissions = asObject(value, 'payload.metadata.permissions');

  if (permissions.owner_user_id !== undefined) {
    requireNonNegativeInteger(
      permissions.owner_user_id,
      'payload.metadata.permissions.owner_user_id',
    );
  }

  optionalNonNegativeIntegerArray(
    permissions.viewer_user_ids,
    'payload.metadata.permissions.viewer_user_ids',
  );
  optionalNonNegativeIntegerArray(
    permissions.viewer_group_ids,
    'payload.metadata.permissions.viewer_group_ids',
  );
}

function asObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PoisonMessageError(`${field} must be an object`);
  }

  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PoisonMessageError(`${field} must be a non-empty string`);
  }

  return value;
}

function optionalString(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new PoisonMessageError(`${field} must be a string`);
  }
}

function requireNonNegativeInteger(value: unknown, field: string): void {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new PoisonMessageError(
      `${field} must be a non-negative integer`,
    );
  }
}

function optionalNonNegativeIntegerArray(
  value: unknown,
  field: string,
): void {
  if (value === undefined) {
    return;
  }

  if (!Array.isArray(value)) {
    throw new PoisonMessageError(
      `${field} must be an array of non-negative integers`,
    );
  }

  for (const item of value) {
    requireNonNegativeInteger(item, field);
  }
}
