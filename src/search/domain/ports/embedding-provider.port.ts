export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

/**
 * Uso del texto que se va a vectorizar. Los modelos asimetricos (familia
 * E5) condicionan la inferencia con un prefijo distinto para consultas y
 * pasajes; los proveedores que no lo necesitan pueden ignorar el hint.
 */
export type EmbeddingKind = 'query' | 'passage';

/**
 * Puerto de dominio para la generacion de embeddings. La implementacion
 * definitiva (Transformers.js + multilingual-e5-small, 384 dims) esta
 * decidida en el ADR-0016 y se implementa en search-service#6 con el
 * adaptador TransformersEmbeddingProvider; el proveedor sintetico
 * deterministico sigue disponible solo para tests.
 */
export interface EmbeddingProvider {
  embed(text: string, kind?: EmbeddingKind): Promise<number[]>;
}
