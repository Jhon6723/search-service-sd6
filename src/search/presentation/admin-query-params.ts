import { BadRequestException } from '@nestjs/common';
import { IndexedDocumentsWindow } from '../domain/ports/search-query-store.port';
import { readDate, RawQueryParams } from './search-query-params';

export interface ParsedIndexedDocumentsQuery {
  window: IndexedDocumentsWindow;
}

/**
 * Ventana temporal de reconciliacion (date_from/date_to en ISO 8601,
 * ambos opcionales; sin ventana lista todo el indice, acotado por el
 * tope operativo del adaptador).
 */
export function parseIndexedDocumentsQuery(
  raw: RawQueryParams,
): ParsedIndexedDocumentsQuery {
  const dateFrom = readDate(raw, 'date_from');
  const dateTo = readDate(raw, 'date_to');

  if (
    dateFrom !== undefined &&
    dateTo !== undefined &&
    Date.parse(dateFrom) > Date.parse(dateTo)
  ) {
    throw new BadRequestException({
      error_code: 'INVALID_DATE_RANGE',
      message: 'date_from must be less than or equal to date_to',
    });
  }

  return {
    window: {
      ...(dateFrom !== undefined ? { dateFrom } : {}),
      ...(dateTo !== undefined ? { dateTo } : {}),
    },
  };
}
