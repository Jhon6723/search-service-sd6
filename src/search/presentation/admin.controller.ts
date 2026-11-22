import {
  Controller,
  Get,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { runWithLogContext } from '../../shared/logging/log-context';
import { ListIndexedDocumentsUseCase } from '../application/use-cases/list-indexed-documents.use-case';
import type { IndexedDocumentsWindow } from '../domain/ports/search-query-store.port';
import { parseIndexedDocumentsQuery } from './admin-query-params';
import { resolveRequestCorrelationId } from './correlation';
import { SearchExceptionFilter } from './search-exception.filter';
import {
  SearchAuthenticatedRequest,
  SearchAdminJwtGuard,
} from './search-jwt.guard';

export interface ListIndexedDocumentsResponseDto {
  engine: 'elasticsearch';
  date_from?: string;
  date_to?: string;
  total: number;
  document_ids: string[];
  truncated: boolean;
}

/**
 * Endpoint administrativo de reconciliacion por ventana temporal
 * (poc-busqueda-cap-evaluacion.md 6.3): devuelve los identificadores
 * indexados en un rango de created_at para que el job de ocr-service
 * los compare con sus trabajos SUCCEEDED y re-emita los faltantes. Sin
 * filtro de permisos: es estado operativo del indice, no contenido.
 */
@Controller('v1/admin')
@UseFilters(SearchExceptionFilter)
@UseGuards(SearchAdminJwtGuard)
export class AdminController {
  constructor(
    private readonly listIndexedDocuments: ListIndexedDocumentsUseCase,
  ) {}

  @Get('indexed-documents')
  listIndexedDocumentsEndpoint(
    @Query() query: Record<string, unknown>,
    @Req() request: SearchAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ListIndexedDocumentsResponseDto> {
    const correlationId = resolveRequestCorrelationId(request);
    response.setHeader('x-correlation-id', correlationId);

    return runWithLogContext({ correlationId }, async () => {
      const { window } = parseIndexedDocumentsQuery(query);
      const result = await this.listIndexedDocuments.execute(window);

      return this.toResponse(window, result);
    });
  }

  private toResponse(
    window: IndexedDocumentsWindow,
    result: { total: number; document_ids: string[]; truncated: boolean },
  ): ListIndexedDocumentsResponseDto {
    return {
      engine: 'elasticsearch',
      ...(window.dateFrom !== undefined
        ? { date_from: window.dateFrom }
        : {}),
      ...(window.dateTo !== undefined ? { date_to: window.dateTo } : {}),
      total: result.total,
      document_ids: result.document_ids,
      truncated: result.truncated,
    };
  }
}
