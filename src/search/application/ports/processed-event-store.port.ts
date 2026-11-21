export const PROCESSED_EVENT_STORE = Symbol('PROCESSED_EVENT_STORE');

/**
 * Resultado de intentar reclamar un messageId:
 * - claimed: este consumidor gano el lease y debe procesar el evento.
 * - processing: otro consumidor (o este mismo en un intento previo) tiene
 *   un lease vigente. NO es un duplicado: el evento aun no esta indexado.
 * - processed: el evento ya se indexo; es un duplicado real.
 */
export type ClaimState = 'claimed' | 'processing' | 'processed';

/**
 * Reclamo de idempotencia con lease. Un lease vencido permite reclamar el
 * evento tras una caida del consumidor.
 */
export interface ProcessedEventStore {
  tryClaim(messageId: string): Promise<ClaimState>;
  markProcessed(messageId: string): Promise<void>;
}
