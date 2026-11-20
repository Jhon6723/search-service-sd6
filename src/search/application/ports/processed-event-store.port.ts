export const PROCESSED_EVENT_STORE = Symbol('PROCESSED_EVENT_STORE');

export interface ProcessedEventStore {
  isProcessed(messageId: string): Promise<boolean>;
  markProcessed(messageId: string): Promise<void>;
}
