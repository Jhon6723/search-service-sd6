export const PROCESSED_EVENT_STORE = Symbol('PROCESSED_EVENT_STORE');

/**
 * Reclamo de idempotencia con lease. tryClaim devuelve true solo al
 * consumidor que gana el documento atomico en Elasticsearch; un lease
 * vencido permite reclamar el evento tras una caida del consumidor.
 */
export interface ProcessedEventStore {
  tryClaim(messageId: string): Promise<boolean>;
  markProcessed(messageId: string): Promise<void>;
}
