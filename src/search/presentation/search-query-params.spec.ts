import { BadRequestException } from '@nestjs/common';
import {
  parseSearchQuery,
  parseSuggestQuery,
} from './search-query-params';

function expectBadRequest(
  callback: () => unknown,
  errorCode: string,
): void {
  try {
    callback();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);

    if (error instanceof BadRequestException) {
      expect(error.getResponse()).toMatchObject({
        error_code: errorCode,
      });
    }

    return;
  }

  throw new Error(`Expected BadRequestException with ${errorCode}`);
}

describe('parseSearchQuery', () => {
  it('applies the OpenAPI defaults when no parameter is provided', () => {
    const parsed = parseSearchQuery({});

    expect(parsed.params).toEqual({
      mode: 'fulltext',
      page: 1,
      page_size: 10,
    });
    expect(parsed.engine).toBe('elasticsearch');
  });

  it('parses every search parameter with its contract type', () => {
    const parsed = parseSearchQuery({
      q: 'incumplimiento penalidad',
      mode: 'fulltext',
      document_type: 'contrato',
      correspondent: 'Inmobiliaria Andina SAS',
      tag: 'legal',
      date_from: '2026-04-01T00:00:00.000Z',
      date_to: '2026-10-31T23:59:59.000Z',
      page: '2',
      page_size: '50',
      engine: 'elasticsearch',
    });

    expect(parsed.params).toEqual({
      q: 'incumplimiento penalidad',
      mode: 'fulltext',
      document_type: 'contrato',
      correspondent: 'Inmobiliaria Andina SAS',
      tag: 'legal',
      date_from: '2026-04-01T00:00:00.000Z',
      date_to: '2026-10-31T23:59:59.000Z',
      page: 2,
      page_size: 50,
    });
    expect(parsed.engine).toBe('elasticsearch');
  });

  it.each(['semantic', 'hybrid'])(
    'accepts the %s mode so the controller can answer 501',
    (mode) => {
      expect(parseSearchQuery({ mode }).params.mode).toBe(mode);
    },
  );

  it('rejects an unknown mode', () => {
    expectBadRequest(
      () => parseSearchQuery({ mode: 'fuzzy' }),
      'INVALID_MODE',
    );
  });

  it('rejects an unknown document type', () => {
    expectBadRequest(
      () => parseSearchQuery({ document_type: 'otro' }),
      'INVALID_DOCUMENT_TYPE',
    );
  });

  it.each(['0', '-1', '1.5', 'abc', ''])(
    'rejects an invalid page value %p',
    (page) => {
      expectBadRequest(
        () => parseSearchQuery({ page }),
        'INVALID_PAGE',
      );
    },
  );

  it('rejects a page_size above the contract maximum', () => {
    expectBadRequest(
      () => parseSearchQuery({ page_size: '51' }),
      'INVALID_PAGE_SIZE',
    );
  });

  it('rejects a non integer page_size', () => {
    expectBadRequest(
      () => parseSearchQuery({ page_size: 'ten' }),
      'INVALID_PAGE_SIZE',
    );
  });

  it.each([
    'not-a-date',
    '2026-02-30T00:00:00.000Z',
    '2026-04-01',
    '2026-13-01T00:00:00.000Z',
  ])('rejects the invalid date_from %p', (dateFrom) => {
    expectBadRequest(
      () => parseSearchQuery({ date_from: dateFrom }),
      'INVALID_DATE_FROM',
    );
  });

  it('rejects an invalid date_to', () => {
    expectBadRequest(
      () => parseSearchQuery({ date_to: 'yesterday' }),
      'INVALID_DATE_TO',
    );
  });

  it('rejects date_from greater than date_to', () => {
    expectBadRequest(
      () =>
        parseSearchQuery({
          date_from: '2026-10-31T23:59:59.000Z',
          date_to: '2026-04-01T00:00:00.000Z',
        }),
      'INVALID_DATE_RANGE',
    );
  });

  it('accepts equal date_from and date_to', () => {
    const value = '2026-04-01T00:00:00.000Z';

    expect(
      parseSearchQuery({ date_from: value, date_to: value }).params,
    ).toMatchObject({ date_from: value, date_to: value });
  });

  it('rejects an unknown engine', () => {
    expectBadRequest(
      () => parseSearchQuery({ engine: 'solr' }),
      'INVALID_ENGINE',
    );
  });

  it('rejects a repeated query parameter', () => {
    expectBadRequest(
      () => parseSearchQuery({ q: ['uno', 'dos'] }),
      'INVALID_QUERY_PARAMS',
    );
  });
});

describe('parseSuggestQuery', () => {
  it('applies the OpenAPI defaults and trims the prefix', () => {
    expect(parseSuggestQuery({ prefix: '  Poliza  ' })).toEqual({
      prefix: 'Poliza',
      limit: 5,
      engine: 'elasticsearch',
    });
  });

  it('parses limit and engine', () => {
    expect(
      parseSuggestQuery({
        prefix: 'Poliza',
        limit: '20',
        engine: 'elasticsearch',
      }),
    ).toEqual({
      prefix: 'Poliza',
      limit: 20,
      engine: 'elasticsearch',
    });
  });

  it.each([undefined, '', 'a', '  a  '])(
    'rejects the missing or too short prefix %p',
    (prefix) => {
      expectBadRequest(
        () => parseSuggestQuery({ prefix }),
        'INVALID_PREFIX',
      );
    },
  );

  it.each(['0', '21', 'abc', '-3'])(
    'rejects the invalid limit %p',
    (limit) => {
      expectBadRequest(
        () => parseSuggestQuery({ prefix: 'Poliza', limit }),
        'INVALID_LIMIT',
      );
    },
  );

  it('rejects an unknown engine', () => {
    expectBadRequest(
      () => parseSuggestQuery({ prefix: 'Poliza', engine: 'solr' }),
      'INVALID_ENGINE',
    );
  });
});
