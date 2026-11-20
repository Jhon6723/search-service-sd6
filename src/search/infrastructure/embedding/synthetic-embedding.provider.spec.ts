import {
  SYNTHETIC_EMBEDDING_DIMS,
  SyntheticEmbeddingProvider,
} from './synthetic-embedding.provider';

describe('SyntheticEmbeddingProvider', () => {
  const provider = new SyntheticEmbeddingProvider();

  it('produces a normalized vector of the expected dimensions', () => {
    const vec = provider.embed('factura de energia electrica');

    expect(vec).toHaveLength(SYNTHETIC_EMBEDDING_DIMS);
    const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it('is deterministic', () => {
    expect(provider.embed('contrato de arrendamiento')).toEqual(
      provider.embed('contrato de arrendamiento'),
    );
  });

  it('never returns a zero vector', () => {
    const vec = provider.embed('   ');
    expect(vec.some((v) => v !== 0)).toBe(true);
  });
});
