import { EmbeddingProvider } from '../../domain/ports/embedding-provider.port';

export const SYNTHETIC_EMBEDDING_DIMS = 16;

/**
 * Semilla temporal portada de la PoC: embedding deterministico por hash
 * de tokens. NO es semantico real; existe para que el pipeline de
 * indexacion y las consultas knn funcionen de punta a punta hasta que
 * la issue search-service#6 cablee multilingual-e5-small (384 dims).
 */
export class SyntheticEmbeddingProvider implements EmbeddingProvider {
  async embed(text: string): Promise<number[]> {
    const vec = new Array<number>(SYNTHETIC_EMBEDDING_DIMS).fill(0);
    const tokens = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/)
      .filter(Boolean);

    for (const token of tokens) {
      let hash = 2166136261;
      for (let c = 0; c < token.length; c++) {
        hash ^= token.charCodeAt(c);
        hash = Math.imul(hash, 16777619);
      }
      vec[Math.abs(hash) % SYNTHETIC_EMBEDDING_DIMS] += 1;
    }

    const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
    if (norm === 0) {
      vec[0] = 1;
      return vec;
    }

    return vec.map((v) => Number((v / norm).toFixed(6)));
  }
}
