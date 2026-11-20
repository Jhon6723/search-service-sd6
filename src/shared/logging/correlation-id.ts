import { randomUUID } from 'node:crypto';

const CORRELATION_HEADERS = ['x-correlation-id', 'x-request-id'] as const;

export function normalizeCorrelationId(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed.length > 0 ? trimmed : undefined;
}

export function readCorrelationIdHeader(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  for (const name of CORRELATION_HEADERS) {
    const value = headers[name];
    const candidate = Array.isArray(value) ? value[0] : value;
    const correlationId = normalizeCorrelationId(candidate);

    if (correlationId !== undefined) {
      return correlationId;
    }
  }

  return undefined;
}

export function resolveCorrelationId(
  ...candidates: Array<string | undefined>
): string {
  for (const candidate of candidates) {
    const correlationId = normalizeCorrelationId(candidate);

    if (correlationId !== undefined) {
      return correlationId;
    }
  }

  return randomUUID();
}
