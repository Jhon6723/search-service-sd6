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
    event: parseOcrCompletedEvent(
      parsed,
      messageId,
      message.properties.timestamp,
    ),
    messageId,
  };
}

/**
 * ADR-0015 define OcrCompleted como un evento plano enriquecido. El
 * consumidor adapta ese cuerpo a la representacion interna
 * OcrCompletedEvent sin exponer el envelope: event_id y occurred_at se
 * derivan de las propiedades AMQP, no del cuerpo. artifact_ref y options
 * se aceptan por compatibilidad con el productor y se ignoran.
 */
function parseOcrCompletedEvent(
  value: unknown,
  messageId: string,
  timestamp: number | undefined,
): OcrCompletedEvent {
  const body = asObject(value, 'body');

  const jobId = requireNonEmptyString(body.job_id, 'job_id');
  const externalReference = requireNonEmptyString(
    body.external_reference,
    'external_reference',
  );
  const correlationId = requireNonEmptyString(
    body.correlation_id,
    'correlation_id',
  );

  if (typeof body.text !== 'string') {
    throw new PoisonMessageError('text must be a string');
  }

  const language = requireNonEmptyString(body.language, 'language');

  if (
    typeof body.page_count !== 'number' ||
    !Number.isInteger(body.page_count) ||
    body.page_count < 0
  ) {
    throw new PoisonMessageError(
      'page_count must be a non-negative integer',
    );
  }

  const resultRef = requireNonEmptyString(
    body.result_ref,
    'result_ref',
  );

  if (body.created_at !== undefined) {
    requireNonEmptyString(body.created_at, 'created_at');
  }

  if (body.metadata !== undefined) {
    validateMetadata(body.metadata);
  }

  return {
    event_id: messageId,
    event_type: OCR_COMPLETED_TYPE,
    occurred_at: resolveOccurredAt(timestamp),
    correlation_id: correlationId,
    payload: {
      job_id: jobId,
      external_reference: externalReference,
      text: body.text,
      language,
      page_count: body.page_count,
      result_ref: resultRef,
      ...(body.created_at !== undefined
        ? { created_at: body.created_at as string }
        : {}),
      ...(body.metadata !== undefined
        ? { metadata: body.metadata as OcrCompletedEvent['payload']['metadata'] }
        : {}),
    },
  };
}

function resolveOccurredAt(timestamp: number | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return new Date().toISOString();
  }

  // AMQP 0-9-1 define timestamp en segundos desde epoch.
  return new Date(timestamp * 1000).toISOString();
}

function validateMetadata(value: unknown): void {
  const metadata = asObject(value, 'metadata');

  optionalString(metadata.title, 'metadata.title');
  optionalString(metadata.correspondent, 'metadata.correspondent');
  optionalString(metadata.document_type, 'metadata.document_type');

  if (metadata.tags !== undefined) {
    if (
      !Array.isArray(metadata.tags) ||
      metadata.tags.some((tag) => typeof tag !== 'string')
    ) {
      throw new PoisonMessageError(
        'metadata.tags must be an array of strings',
      );
    }
  }

  if (metadata.permissions !== undefined) {
    validatePermissions(metadata.permissions);
  }
}

function validatePermissions(value: unknown): void {
  const permissions = asObject(value, 'metadata.permissions');

  if (permissions.owner_user_id !== undefined) {
    requireNonNegativeInteger(
      permissions.owner_user_id,
      'metadata.permissions.owner_user_id',
    );
  }

  optionalNonNegativeIntegerArray(
    permissions.viewer_user_ids,
    'metadata.permissions.viewer_user_ids',
  );
  optionalNonNegativeIntegerArray(
    permissions.viewer_group_ids,
    'metadata.permissions.viewer_group_ids',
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
