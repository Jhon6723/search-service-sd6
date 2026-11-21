import { createHash } from 'node:crypto';
import type {
  ClaimState,
  ProcessedEventStore,
} from '../../application/ports/processed-event-store.port';
import { ElasticsearchRequestError } from './elasticsearch.error';

export const PROCESSED_EVENTS_INDEX_SUFFIX = '_processed_events';

/**
 * Duracion del lease de procesamiento. Es menor que el primer backoff
 * (5 s) para que un reintento pueda reclamar el evento si el consumidor
 * anterior cayo o fallo antes de marcarlo como procesado.
 */
export const PROCESSED_EVENT_CLAIM_LEASE_MS = 4000;

export function processedEventsIndexName(indexName: string): string {
  return `${indexName}${PROCESSED_EVENTS_INDEX_SUFFIX}`;
}

interface StoredClaim {
  _seq_no: number;
  _primary_term: number;
  _source?: {
    state?: string;
    lease_expires_at?: string;
  };
}

export class ElasticsearchProcessedEventStore implements ProcessedEventStore {
  private ensureIndexPromise: Promise<void> | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly indexName: string,
  ) {}

  /**
   * Crea el documento de reclamo con op_type=create. Si ya existe:
   * - processed: el evento ya se indexo (duplicado real).
   * - processing con lease vigente: alguien lo tiene en curso; NO es
   *   duplicado, el llamador debe reintentar mas tarde.
   * - processing con lease vencido: se reclama con control optimista.
   */
  async tryClaim(messageId: string): Promise<ClaimState> {
    await this.ensureIndex();

    const created = await this.createClaim(messageId);

    if (created.ok) {
      return 'claimed';
    }

    if (created.status !== 409) {
      throw await this.requestError(
        created,
        `processed event claim`,
      );
    }

    const current = await this.getClaim(messageId);

    if (current === null) {
      const retried = await this.createClaim(messageId);

      if (retried.ok) {
        return 'claimed';
      }

      if (retried.status === 409) {
        return 'processing';
      }

      throw await this.requestError(retried, 'processed event claim');
    }

    if (current._source?.state === 'processed') {
      return 'processed';
    }

    const leaseExpiresAt = Date.parse(
      current._source?.lease_expires_at ?? '',
    );

    if (
      Number.isFinite(leaseExpiresAt) &&
      leaseExpiresAt > Date.now()
    ) {
      return 'processing';
    }

    const reclaimed = await this.writeClaim(messageId, current);

    if (reclaimed.status === 409) {
      return 'processing';
    }

    if (!reclaimed.ok) {
      throw await this.requestError(
        reclaimed,
        'processed event claim',
      );
    }

    return 'claimed';
  }

  async markProcessed(messageId: string): Promise<void> {
    await this.ensureIndex();

    const res = await fetch(`${this.documentUrl(messageId)}?refresh=wait_for`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_id: messageId,
        state: 'processed',
        processed_at: new Date().toISOString(),
      }),
    });

    if (!res.ok) {
      throw await this.requestError(
        res,
        'processed event write',
      );
    }
  }

  ensureIndex(): Promise<void> {
    if (this.ensureIndexPromise === null) {
      this.ensureIndexPromise = this.createIndexIfMissing().catch(
        (error: unknown) => {
          this.ensureIndexPromise = null;
          throw error;
        },
      );
    }

    return this.ensureIndexPromise;
  }

  private createClaim(messageId: string): Promise<Response> {
    return fetch(
      `${this.documentUrl(messageId)}?refresh=wait_for&op_type=create`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: this.claimBody(messageId),
      },
    );
  }

  private writeClaim(
    messageId: string,
    current: StoredClaim,
  ): Promise<Response> {
    return fetch(
      `${this.documentUrl(messageId)}?refresh=wait_for&if_seq_no=${current._seq_no}&if_primary_term=${current._primary_term}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: this.claimBody(messageId),
      },
    );
  }

  private claimBody(messageId: string): string {
    const now = Date.now();

    return JSON.stringify({
      message_id: messageId,
      state: 'processing',
      claimed_at: new Date(now).toISOString(),
      lease_expires_at: new Date(
        now + PROCESSED_EVENT_CLAIM_LEASE_MS,
      ).toISOString(),
    });
  }

  private async getClaim(
    messageId: string,
  ): Promise<StoredClaim | null> {
    const res = await fetch(this.documentUrl(messageId));

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      throw await this.requestError(res, 'processed event lookup');
    }

    return (await res.json()) as StoredClaim;
  }

  private async requestError(
    res: Response,
    operation: string,
  ): Promise<ElasticsearchRequestError> {
    const body = await res.text();

    return new ElasticsearchRequestError(
      `Elasticsearch HTTP ${res.status} on ${this.indexName} ${operation}: ${body}`,
      res.status,
      this.indexName,
    );
  }

  private async createIndexIfMissing(): Promise<void> {
    const head = await fetch(`${this.baseUrl}/${this.indexName}`, {
      method: 'HEAD',
    });

    if (head.ok) {
      return;
    }

    if (head.status !== 404) {
      throw new ElasticsearchRequestError(
        `Elasticsearch HTTP ${head.status} checking processed events index`,
        head.status,
        this.indexName,
      );
    }

    const res = await fetch(`${this.baseUrl}/${this.indexName}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          number_of_shards: 1,
          number_of_replicas: 0,
        },
        mappings: {
          properties: {
            message_id: { type: 'keyword' },
            state: { type: 'keyword' },
            claimed_at: { type: 'date' },
            lease_expires_at: { type: 'date' },
            processed_at: { type: 'date' },
          },
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new ElasticsearchRequestError(
        `Elasticsearch HTTP ${res.status} creating processed events index: ${body}`,
        res.status,
        this.indexName,
      );
    }
  }

  private documentUrl(messageId: string): string {
    const id = createHash('sha256').update(messageId).digest('hex');
    return `${this.baseUrl}/${this.indexName}/_doc/${id}`;
  }
}
