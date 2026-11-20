import { createHash } from 'node:crypto';
import type { ProcessedEventStore } from '../../application/ports/processed-event-store.port';

export const PROCESSED_EVENTS_INDEX_SUFFIX = '_processed_events';

export function processedEventsIndexName(indexName: string): string {
  return `${indexName}${PROCESSED_EVENTS_INDEX_SUFFIX}`;
}

export class ElasticsearchProcessedEventStore implements ProcessedEventStore {
  private ensureIndexPromise: Promise<void> | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly indexName: string,
  ) {}

  async isProcessed(messageId: string): Promise<boolean> {
    await this.ensureIndex();

    const res = await fetch(this.documentUrl(messageId));

    if (res.status === 404) {
      return false;
    }

    if (!res.ok) {
      throw new Error(
        `Elasticsearch HTTP ${res.status} on ${this.indexName} processed event lookup`,
      );
    }

    return true;
  }

  async markProcessed(messageId: string): Promise<void> {
    await this.ensureIndex();

    const res = await fetch(`${this.documentUrl(messageId)}?refresh=wait_for`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_id: messageId,
        processed_at: new Date().toISOString(),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(
        `Elasticsearch HTTP ${res.status} on ${this.indexName} processed event write: ${body}`,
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

  private async createIndexIfMissing(): Promise<void> {
    const head = await fetch(`${this.baseUrl}/${this.indexName}`, {
      method: 'HEAD',
    });

    if (head.ok) {
      return;
    }

    if (head.status !== 404) {
      throw new Error(
        `Elasticsearch HTTP ${head.status} checking processed events index`,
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
            processed_at: { type: 'date' },
          },
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(
        `Elasticsearch HTTP ${res.status} creating processed events index: ${body}`,
      );
    }
  }

  private documentUrl(messageId: string): string {
    const id = createHash('sha256').update(messageId).digest('hex');
    return `${this.baseUrl}/${this.indexName}/_doc/${id}`;
  }
}
