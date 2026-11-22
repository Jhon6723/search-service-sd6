import {
  BadRequestException,
  ConflictException,
  Controller,
  HttpCode,
  Post,
  Body,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { runWithLogContext } from '../../shared/logging/log-context';
import { ProcessOcrCompletedUseCase } from '../application/use-cases/process-ocr-completed.use-case';
import { ClaimInProgressError } from '../application/errors/claim-in-progress.error';
import type { OcrCompletedEvent } from '../domain/types/search.types';
import {
  OcrCompletedContractError,
  parseOcrCompletedBody,
  requireNonEmptyEventString,
  resolveOccurredAtIso,
} from '../domain/validators/ocr-completed-body.validator';
import { resolveRequestCorrelationId } from './correlation';
import { SearchExceptionFilter } from './search-exception.filter';
import {
  SearchAuthenticatedRequest,
  SearchAdminJwtGuard,
} from './search-jwt.guard';

export interface IngestOcrCompletedResponseDto {
  status: 'INDEXED' | 'DUPLICATE';
  document_id: string;
  event_id: string;
}

function invalidEvent(message: string): never {
  throw new BadRequestException({ error_code: 'INVALID_EVENT', message });
}

/**
 * Adapta el cuerpo del espejo HTTP a la envolvente interna: event_id es
 * obligatorio y actua como clave de idempotencia (equivalente al
 * messageId AMQP); occurred_at es ISO 8601 opcional y por defecto es la
 * hora de recepcion, igual que el timestamp AMQP ausente.
 */
export function parseOcrCompletedHttpBody(value: unknown): OcrCompletedEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidEvent('body must be a JSON object');
  }

  const body = value as Record<string, unknown>;

  let eventId: string;

  try {
    eventId = requireNonEmptyEventString(body.event_id, 'event_id');
  } catch (error) {
    invalidEvent(
      error instanceof Error ? error.message : 'event_id is required',
    );
  }

  let occurredAt: string;

  try {
    occurredAt = resolveOccurredAtIso(body.occurred_at);
  } catch (error) {
    invalidEvent(
      error instanceof Error ? error.message : 'occurred_at is invalid',
    );
  }

  try {
    return parseOcrCompletedBody(body, { eventId, occurredAt });
  } catch (error) {
    if (error instanceof OcrCompletedContractError) {
      invalidEvent(error.message);
    }

    throw error;
  }
}

/**
 * Espejo HTTP del contrato (openapi-search-v1.yaml): ejecuta la misma
 * proyeccion idempotente que el consumidor AMQP. Protegido con el scope
 * search:admin (ver AdminApiModule): una reindexacion es operacion
 * administrativa, no de consulta.
 */
@Controller('v1')
@UseFilters(SearchExceptionFilter)
@UseGuards(SearchAdminJwtGuard)
export class EventsController {
  constructor(
    private readonly processOcrCompleted: ProcessOcrCompletedUseCase,
  ) {}

  @Post('events/ocr-completed')
  @HttpCode(202)
  ingestOcrCompleted(
    @Body() body: unknown,
    @Req() request: SearchAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IngestOcrCompletedResponseDto> {
    const correlationId = resolveRequestCorrelationId(request);
    response.setHeader('x-correlation-id', correlationId);

    return runWithLogContext({ correlationId }, async () => {
      const event = parseOcrCompletedHttpBody(body);

      try {
        const result = await this.processOcrCompleted.execute(event, {
          messageId: event.event_id,
        });

        const status: 'INDEXED' | 'DUPLICATE' =
          result.status === 'indexed' ? 'INDEXED' : 'DUPLICATE';

        return {
          status,
          document_id: result.documentId,
          event_id: result.eventId,
        };
      } catch (error) {
        if (error instanceof ClaimInProgressError) {
          throw new ConflictException({
            error_code: 'EVENT_IN_PROGRESS',
            message: `Event ${event.event_id} has a processing claim in progress`,
          });
        }

        throw error;
      }
    });
  }
}
