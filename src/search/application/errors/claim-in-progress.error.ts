/**
 * El evento tiene un lease de procesamiento vigente. No esta indexado
 * todavia, asi que el mensaje no se puede ACKear como duplicado: se
 * trata como error transitorio y se reintenta con backoff (el primer
 * retry, 5 s, es mayor que el lease de 4 s).
 */
export class ClaimInProgressError extends Error {
  constructor(messageId: string) {
    super(`OcrCompleted message ${messageId} has a live processing lease`);
    this.name = 'ClaimInProgressError';
  }
}
