import type { OcrCompletedEvent } from '../types/search.types';

export const OCR_COMPLETED_EVENT_TYPE = 'OcrCompleted';
export const OCR_COMPLETED_SCHEMA_VERSION = 1;

/**
 * Error de violacion del contrato plano del ADR-0015. La via AMQP lo
 * traduce a PoisonMessageError (DLQ sin reintentos) y el espejo HTTP lo
 * traduce a 400; ambas vias comparten esta validacion para que el cuerpo
 * del evento se interprete igual venga por donde venga.
 */
export class OcrCompletedContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrCompletedContractError';
  }
}

export interface OcrCompletedEnvelope {
  /** Identidad del evento: AMQP messageId o el event_id del espejo HTTP. */
  eventId: string;
  /** ISO 8601 ya resuelto por el transporte. */
  occurredAt: string;
}

export function requireNonEmptyEventString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OcrCompletedContractError(`${field} must be a non-empty string`);
  }

  return value;
}

/**
 * occurred_at del espejo HTTP: ISO 8601 estricto o ausente (se toma la
 * hora de recepcion, mismo fallback que el timestamp AMQP omitido).
 */
export function resolveOccurredAtIso(
  value: unknown,
  field = 'occurred_at',
): string {
  if (value === undefined) {
    return new Date().toISOString();
  }

  const raw = requireNonEmptyEventString(value, field);
  const millis = Date.parse(raw);

  if (!Number.isFinite(millis)) {
    throw new OcrCompletedContractError(`${field} must be a valid ISO 8601 date-time`);
  }

  return raw;
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new OcrCompletedContractError(`${field} must be an object`);
  }

  return value as Record<string, unknown>;
}

function optionalString(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new OcrCompletedContractError(`${field} must be a string`);
  }
}

function requireNonNegativeInteger(value: unknown, field: string): void {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new OcrCompletedContractError(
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
    throw new OcrCompletedContractError(
      `${field} must be an array of non-negative integers`,
    );
  }

  for (const item of value) {
    requireNonNegativeInteger(item, field);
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
      throw new OcrCompletedContractError(
        'metadata.tags must be an array of strings',
      );
    }
  }

  if (metadata.permissions !== undefined) {
    validatePermissions(metadata.permissions);
  }
}

/**
 * Validacion del contrato plano enriquecido del ADR-0015, compartida por
 * el consumidor AMQP y el espejo HTTP POST /v1/events/ocr-completed. La
 * envolvente (event_id y occurred_at) la aporta cada transporte: el AMQP
 * las deriva de messageId/timestamp y el HTTP del cuerpo. artifact_ref y
 * options se aceptan por compatibilidad con el productor y se ignoran.
 */
export function parseOcrCompletedBody(
  value: unknown,
  envelope: OcrCompletedEnvelope,
): OcrCompletedEvent {
  const body = asObject(value, 'body');

  const jobId = requireNonEmptyEventString(body.job_id, 'job_id');
  const externalReference = requireNonEmptyEventString(
    body.external_reference,
    'external_reference',
  );
  const correlationId = requireNonEmptyEventString(
    body.correlation_id,
    'correlation_id',
  );

  if (typeof body.text !== 'string') {
    throw new OcrCompletedContractError('text must be a string');
  }

  const language = requireNonEmptyEventString(body.language, 'language');

  if (
    typeof body.page_count !== 'number' ||
    !Number.isInteger(body.page_count) ||
    body.page_count < 0
  ) {
    throw new OcrCompletedContractError(
      'page_count must be a non-negative integer',
    );
  }

  requireNonEmptyEventString(body.result_ref, 'result_ref');

  if (body.created_at !== undefined) {
    requireNonEmptyEventString(body.created_at, 'created_at');
  }

  if (body.metadata !== undefined) {
    validateMetadata(body.metadata);
  }

  return {
    event_id: envelope.eventId,
    event_type: OCR_COMPLETED_EVENT_TYPE,
    occurred_at: envelope.occurredAt,
    correlation_id: correlationId,
    payload: {
      job_id: jobId,
      external_reference: externalReference,
      text: body.text,
      language,
      page_count: body.page_count,
      result_ref: body.result_ref as string,
      ...(body.created_at !== undefined
        ? { created_at: body.created_at as string }
        : {}),
      ...(body.metadata !== undefined
        ? {
            metadata: body.metadata as OcrCompletedEvent['payload']['metadata'],
          }
        : {}),
    },
  };
}
