export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

/**
 * Puerto de dominio para la generacion de embeddings. La implementacion
 * definitiva (Transformers.js + multilingual-e5-small, 384 dims) queda
 * decidida en el ADR-0016 y se implementa en search-service#6; la semilla
 * actual usa un proveedor sintetico deterministico en infrastructure.
 */
export interface EmbeddingProvider {
  embed(text: string): number[];
}
