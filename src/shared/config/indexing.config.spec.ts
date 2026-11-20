import {
  DEFAULT_INDEXING_MAX_ATTEMPTS,
  loadIndexingConfig,
} from './indexing.config';

describe('loadIndexingConfig', () => {
  it('defaults the maximum attempts to cover the backoff levels', () => {
    expect(loadIndexingConfig({})).toEqual({
      maxAttempts: DEFAULT_INDEXING_MAX_ATTEMPTS,
    });
    expect(DEFAULT_INDEXING_MAX_ATTEMPTS).toBe(4);
  });

  it('loads a positive integer from the environment', () => {
    expect(
      loadIndexingConfig({ SEARCH_INDEXING_MAX_ATTEMPTS: '2' }),
    ).toEqual({ maxAttempts: 2 });
  });

  it.each(['0', '-1', '1.5', 'abc', '   '])(
    'fails closed when SEARCH_INDEXING_MAX_ATTEMPTS is %j',
    (value) => {
      expect(() =>
        loadIndexingConfig({ SEARCH_INDEXING_MAX_ATTEMPTS: value }),
      ).toThrow(
        'SEARCH_INDEXING_MAX_ATTEMPTS must be a positive integer',
      );
    },
  );
});
