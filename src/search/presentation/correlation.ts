import { Request } from 'express';
import {
  readCorrelationIdHeader,
  resolveCorrelationId,
} from '../../shared/logging/correlation-id';

type RequestWithCorrelation = Request & { correlationId?: string };

export function resolveRequestCorrelationId(
  request: RequestWithCorrelation,
): string {
  if (request.correlationId !== undefined) {
    return request.correlationId;
  }

  const correlationId = resolveCorrelationId(
    readCorrelationIdHeader(request.headers),
  );
  request.correlationId = correlationId;

  return correlationId;
}
