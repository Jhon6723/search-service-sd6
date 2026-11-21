import { ClaimInProgressError } from '../../../search/application/errors/claim-in-progress.error';
import { ElasticsearchRequestError } from '../../../search/infrastructure/elasticsearch/elasticsearch.error';
import { PoisonMessageError } from './poison-message.error';
import {
  classifyProcessingError,
  PermanentProcessingError,
} from './processing-error-classifier';

describe('classifyProcessingError', () => {
  it('treats validation poison as permanent', () => {
    expect(
      classifyProcessingError(new PoisonMessageError('missing field')),
    ).toBe('permanent');
  });

  it('treats a live claim lease as transient so it is retried, not dropped', () => {
    expect(
      classifyProcessingError(new ClaimInProgressError('msg-1')),
    ).toBe('transient');
  });

  it('treats permanent processing errors as permanent', () => {
    expect(
      classifyProcessingError(new PermanentProcessingError('bad domain state')),
    ).toBe('permanent');
  });

  it.each([400, 401, 403, 404, 413, 422])(
    'treats Elasticsearch HTTP %s as permanent',
    (status) => {
      expect(
        classifyProcessingError(
          new ElasticsearchRequestError(`Elasticsearch HTTP ${status}`, status),
        ),
      ).toBe('permanent');
    },
  );

  it.each([408, 409, 425, 429, 500, 502, 503, 504])(
    'treats Elasticsearch HTTP %s as transient',
    (status) => {
      expect(
        classifyProcessingError(
          new ElasticsearchRequestError(`Elasticsearch HTTP ${status}`, status),
        ),
      ).toBe('transient');
    },
  );

  it.each(['fetch failed', 'connect ECONNREFUSED', 'socket timeout'])(
    'treats network failure %j as transient',
    (message) => {
      expect(classifyProcessingError(new Error(message))).toBe('transient');
    },
  );

  it('retries unclassified errors until the maximum attempts and then DLQs', () => {
    expect(classifyProcessingError(new Error('mystery'))).toBe('transient');
  });
});
