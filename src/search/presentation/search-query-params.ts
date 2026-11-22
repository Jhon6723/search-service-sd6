import { BadRequestException } from '@nestjs/common';
import {
  SearchMode,
  SearchQueryParams,
} from '../domain/types/search.types';

export type SearchEngine = 'elasticsearch' | 'mongodb';

const SEARCH_MODES: readonly SearchMode[] = [
  'fulltext',
  'semantic',
  'hybrid',
];
const DOCUMENT_TYPES = [
  'factura',
  'contrato',
  'informe',
  'recibo',
  'poliza',
] as const;
const ENGINES: readonly SearchEngine[] = ['elasticsearch', 'mongodb'];

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export type RawQueryParams = Record<string, unknown>;

export interface ParsedSearchQuery {
  params: SearchQueryParams;
  engine: SearchEngine;
}

export interface ParsedSuggestQuery {
  prefix: string;
  limit: number;
  engine: SearchEngine;
}

function badRequest(errorCode: string, message: string): never {
  throw new BadRequestException({ error_code: errorCode, message });
}

function readOptionalString(
  raw: RawQueryParams,
  name: string,
): string | undefined {
  const value = raw[name];

  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string') {
    badRequest(
      'INVALID_QUERY_PARAMS',
      `${name} must be provided as a single string value`,
    );
  }

  return value.trim().length > 0 ? value : undefined;
}

function readInteger(
  raw: RawQueryParams,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum?: number,
): number {
  const value = raw[name];

  if (value === undefined) {
    return defaultValue;
  }

  const errorCode = `INVALID_${name.toUpperCase()}`;
  const range =
    maximum === undefined
      ? `greater than or equal to ${minimum}`
      : `between ${minimum} and ${maximum}`;

  if (typeof value !== 'string') {
    badRequest(errorCode, `${name} must be an integer ${range}`);
  }

  const trimmed = value.trim();

  if (!/^\d+$/.test(trimmed)) {
    badRequest(errorCode, `${name} must be an integer ${range}`);
  }

  const parsed = Number(trimmed);

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minimum ||
    (maximum !== undefined && parsed > maximum)
  ) {
    badRequest(errorCode, `${name} must be an integer ${range}`);
  }

  return parsed;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function readDate(raw: RawQueryParams, name: string): string | undefined {
  const value = readOptionalString(raw, name);

  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  const match = ISO_DATE_TIME.exec(trimmed);

  if (match === null) {
    badRequest(
      `INVALID_${name.toUpperCase()}`,
      `${name} must be a valid ISO 8601 date-time`,
    );
  }

  const [, year, month, day, hour, minute, second] = match;
  const numericYear = Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);

  if (
    numericMonth < 1 ||
    numericMonth > 12 ||
    numericDay < 1 ||
    numericDay > daysInMonth(numericYear, numericMonth) ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(second) > 59 ||
    Number.isNaN(Date.parse(trimmed))
  ) {
    badRequest(
      `INVALID_${name.toUpperCase()}`,
      `${name} must be a valid ISO 8601 date-time`,
    );
  }

  return trimmed;
}

function readMode(raw: RawQueryParams): SearchMode {
  const value = readOptionalString(raw, 'mode');
  const mode = (value?.trim() ?? 'fulltext') as SearchMode;

  if (!SEARCH_MODES.includes(mode)) {
    badRequest('INVALID_MODE', 'mode must be one of: fulltext, semantic, hybrid');
  }

  return mode;
}

function readDocumentType(raw: RawQueryParams): string | undefined {
  const value = readOptionalString(raw, 'document_type');
  const documentType = value?.trim();

  if (
    documentType !== undefined &&
    !DOCUMENT_TYPES.includes(
      documentType as (typeof DOCUMENT_TYPES)[number],
    )
  ) {
    badRequest(
      'INVALID_DOCUMENT_TYPE',
      'document_type must be one of: factura, contrato, informe, recibo, poliza',
    );
  }

  return documentType;
}

function readEngine(raw: RawQueryParams): SearchEngine {
  const value = readOptionalString(raw, 'engine');
  const engine = (value?.trim() ?? 'elasticsearch') as SearchEngine;

  if (!ENGINES.includes(engine)) {
    badRequest('INVALID_ENGINE', 'engine must be one of: elasticsearch, mongodb');
  }

  return engine;
}

export function parseSearchQuery(raw: RawQueryParams): ParsedSearchQuery {
  const q = readOptionalString(raw, 'q');
  const mode = readMode(raw);
  const documentType = readDocumentType(raw);
  const correspondent = readOptionalString(raw, 'correspondent');
  const tag = readOptionalString(raw, 'tag');
  const dateFrom = readDate(raw, 'date_from');
  const dateTo = readDate(raw, 'date_to');

  if (
    dateFrom !== undefined &&
    dateTo !== undefined &&
    Date.parse(dateFrom) > Date.parse(dateTo)
  ) {
    badRequest(
      'INVALID_DATE_RANGE',
      'date_from must be less than or equal to date_to',
    );
  }

  const page = readInteger(raw, 'page', 1, 1);
  const pageSize = readInteger(raw, 'page_size', 10, 1, 50);
  const engine = readEngine(raw);

  const params: SearchQueryParams = {
    mode,
    page,
    page_size: pageSize,
  };

  if (q !== undefined) {
    params.q = q;
  }
  if (documentType !== undefined) params.document_type = documentType;
  if (correspondent !== undefined) params.correspondent = correspondent;
  if (tag !== undefined) params.tag = tag;
  if (dateFrom !== undefined) params.date_from = dateFrom;
  if (dateTo !== undefined) params.date_to = dateTo;

  return { params, engine };
}

export function parseSuggestQuery(
  raw: RawQueryParams,
): ParsedSuggestQuery {
  const prefixValue = readOptionalString(raw, 'prefix');
  const prefix = prefixValue?.trim();

  if (prefix === undefined || prefix.length < 2) {
    badRequest(
      'INVALID_PREFIX',
      'prefix query parameter (min 2 chars) is required',
    );
  }

  return {
    prefix,
    limit: readInteger(raw, 'limit', 5, 1, 20),
    engine: readEngine(raw),
  };
}
