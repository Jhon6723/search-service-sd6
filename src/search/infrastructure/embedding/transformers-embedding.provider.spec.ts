import {
  E5_EMBEDDING_DIMS,
  TransformersEmbeddingProvider,
} from './transformers-embedding.provider';

const pipelineMock = jest.fn();

jest.mock('@huggingface/transformers', () => ({
  pipeline: (...args: unknown[]) => pipelineMock(...args),
}));

function makeExtractor(data: Float32Array) {
  return jest.fn().mockResolvedValue({ data });
}

function vector384(): Float32Array {
  const vec = new Float32Array(E5_EMBEDDING_DIMS).fill(0);
  vec[0] = 1;
  return vec;
}

describe('TransformersEmbeddingProvider', () => {
  beforeEach(() => {
    pipelineMock.mockReset();
  });

  it('loads the model once and embeds with pooling mean normalizado', async () => {
    const extractor = makeExtractor(vector384());
    pipelineMock.mockResolvedValue(extractor);

    const provider = new TransformersEmbeddingProvider(
      'intfloat/multilingual-e5-small',
    );

    await provider.embed('contrato de arrendamiento');
    await provider.embed('factura de servicios');

    expect(pipelineMock).toHaveBeenCalledTimes(1);
    expect(pipelineMock).toHaveBeenCalledWith(
      'feature-extraction',
      'intfloat/multilingual-e5-small',
      { dtype: 'fp32' },
    );
    expect(extractor).toHaveBeenNthCalledWith(1, 'passage: contrato de arrendamiento', {
      pooling: 'mean',
      normalize: true,
    });
    expect(extractor).toHaveBeenNthCalledWith(2, 'passage: factura de servicios', {
      pooling: 'mean',
      normalize: true,
    });
  });

  it('prefixes queries with "query: " and passages with "passage: "', async () => {
    const extractor = makeExtractor(vector384());
    pipelineMock.mockResolvedValue(extractor);

    const provider = new TransformersEmbeddingProvider('model');

    await provider.embed('incumplimiento del contrato', 'query');
    await provider.embed('texto del documento');

    expect(extractor).toHaveBeenNthCalledWith(
      1,
      'query: incumplimiento del contrato',
      expect.anything(),
    );
    expect(extractor).toHaveBeenNthCalledWith(
      2,
      'passage: texto del documento',
      expect.anything(),
    );
  });

  it('returns the embedding as a plain number array', async () => {
    pipelineMock.mockResolvedValue(makeExtractor(vector384()));

    const provider = new TransformersEmbeddingProvider('model');
    const vector = await provider.embed('texto');

    expect(vector).toHaveLength(E5_EMBEDDING_DIMS);
    expect(typeof vector[0]).toBe('number');
  });

  it('rejects a model whose dimensionality is not 384', async () => {
    pipelineMock.mockResolvedValue(makeExtractor(new Float32Array(16)));

    const provider = new TransformersEmbeddingProvider('model');

    await expect(provider.embed('texto')).rejects.toThrow(
      'Embedding dimension mismatch',
    );
  });

  it('surfaces model load failures to the caller', async () => {
    pipelineMock.mockRejectedValue(new Error('network down'));

    const provider = new TransformersEmbeddingProvider('model');

    await expect(provider.embed('texto')).rejects.toThrow('network down');
  });
});
