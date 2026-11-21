import {
  isElasticsearchUnavailable,
  normalizeHttpExceptionBody,
  toSearchErrorResponse,
} from './search-error.mapper';

function withProperties(
  error: Error,
  properties: Record<string, unknown>,
): Error {
  return Object.assign(error, properties);
}

describe('isElasticsearchUnavailable', () => {
  it.each([
    ['fetch failed', new Error('fetch failed')],
    [
      'fetch failed with a nested cause',
      new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:9200'),
    ],
    ['HTTP 500', withProperties(new Error('boom'), { status: 500 })],
    ['HTTP 503', withProperties(new Error('boom'), { status: 503 })],
    ['HTTP 429', withProperties(new Error('boom'), { status: 429 })],
    ['HTTP 408', withProperties(new Error('boom'), { status: 408 })],
    [
      'ElasticsearchRequestError',
      withProperties(new Error('request failed'), {
        name: 'ElasticsearchRequestError',
      }),
    ],
    [
      'Elasticsearch HTTP 503 message',
      new Error('Elasticsearch HTTP 503 on /_search: unavailable'),
    ],
    [
      'AbortError',
      withProperties(new Error('aborted'), { name: 'AbortError' }),
    ],
    [
      'ETIMEDOUT',
      withProperties(new Error('socket timed out'), { code: 'ETIMEDOUT' }),
    ],
  ])('classifies %s as unavailable', (_label, error) => {
    expect(isElasticsearchUnavailable(error)).toBe(true);
  });

  it.each([
    ['HTTP 400', withProperties(new Error('bad query'), { status: 400 })],
    ['HTTP 404', withProperties(new Error('missing'), { statusCode: 404 })],
    [
      'Elasticsearch HTTP 400 message',
      new Error('Elasticsearch HTTP 400 on /_search: bad request'),
    ],
    ['unexpected error', new Error('unexpected failure')],
    ['non error value', 'fetch failed'],
  ])('does not classify %s as unavailable', (_label, error) => {
    expect(isElasticsearchUnavailable(error)).toBe(false);
  });
});

describe('toSearchErrorResponse', () => {
  it('maps an unavailable backend to a generic 503 body', () => {
    const mapped = toSearchErrorResponse(new Error('fetch failed'));

    expect(mapped).toEqual({
      status: 503,
      body: {
        error_code: 'SERVICE_UNAVAILABLE',
        message: 'Search service is temporarily unavailable',
      },
    });
    expect(JSON.stringify(mapped.body)).not.toContain('fetch failed');
  });

  it('maps any other error to a generic 500 body', () => {
    const mapped = toSearchErrorResponse(
      new Error('internal secret detail'),
    );

    expect(mapped).toEqual({
      status: 500,
      body: {
        error_code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    });
    expect(JSON.stringify(mapped.body)).not.toContain(
      'internal secret detail',
    );
  });
});

describe('normalizeHttpExceptionBody', () => {
  it('keeps the contract error_code and message', () => {
    expect(
      normalizeHttpExceptionBody({
        error_code: 'INVALID_MODE',
        message: 'mode must be one of: fulltext, semantic, hybrid',
      }),
    ).toEqual({
      error_code: 'INVALID_MODE',
      message: 'mode must be one of: fulltext, semantic, hybrid',
    });
  });

  it('normalizes a default Nest payload', () => {
    expect(
      normalizeHttpExceptionBody({
        statusCode: 400,
        message: ['a', 'b'],
      }),
    ).toEqual({
      error_code: 'BAD_REQUEST',
      message: 'a, b',
    });
  });
});
