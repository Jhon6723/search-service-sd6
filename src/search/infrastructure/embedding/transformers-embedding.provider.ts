import {
  EmbeddingKind,
  EmbeddingProvider,
} from '../../domain/ports/embedding-provider.port';
import { embeddingDuration } from '../../../shared/observability/embedding-metrics';
import { trace } from '@opentelemetry/api';
/**
 * Dimensiones del modelo multilingual-e5-small (ADR-0016). El mapping del
 * indice se crea con esta dimensionalidad; cambiar de modelo exige indice
 * nuevo y reindex via backfill.
 */
export const E5_EMBEDDING_DIMS = 384;

/**
 * Forma minima del pipeline de feature-extraction de Transformers.js. Se
 * declara localmente en vez de importar los tipos de la libreria porque
 * @huggingface/transformers es ESM-only y este proyecto compila a
 * CommonJS (un import type de un ESM exige resolution-mode y encadena
 * configuracion; el contrato real lo garantiza la libreria en runtime).
 */
export interface FeatureExtractionPipeline {
  (text: string, options: { pooling: 'mean'; normalize: boolean }): Promise<{
    data: Float32Array | number[];
  }>;
}

type CreateFeatureExtractionPipeline = (
  task: 'feature-extraction',
  model: string,
  options: { dtype: 'fp32' },
) => Promise<FeatureExtractionPipeline>;

/**
 * Adaptador real del puerto EmbeddingProvider sobre Transformers.js
 * (runtime ONNX en Node.js). El modelo se descarga una sola vez a la
 * cache (~470 MB con fp32) y corre en CPU dentro del proceso; la carga
 * es perezosa: el primer embed paga el arranque del runtime, el resto
 * tarda 10-200 ms.
 *
 * La familia E5 es asimetrica: cada texto debe prefijarse con "query: " o
 * "passage: " segun su uso (convencion del model card de HF), por eso el
 * puerto recibe el hint EmbeddingKind. La salida se normaliza (norma 1):
 * la similitud coseno se reduce a producto punto, como asume la consulta
 * knn del adaptador de Elasticsearch.
 *
 * El import del runtime es dinamico porque la libreria es ESM-only; asi
 * el runtime solo se carga cuando SEARCH_SEMANTIC_ENABLED=true instancia
 * este proveedor. La cache se redirige con SEARCH_EMBEDDING_CACHE_DIR
 * (volumen hf-cache en el compose): por defecto Transformers.js v4
 * cachea dentro de node_modules, que no sobrevive a un npm ci.
 */
export class TransformersEmbeddingProvider implements EmbeddingProvider {
  private extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

  constructor(private readonly modelName: string) {}

  async embed(
    text: string,
    kind: EmbeddingKind = 'passage',
  ): Promise<number[]> {
    const extractor = await this.getExtractor();
    const prefixed = `${kind === 'query' ? 'query' : 'passage'}: ${text}`;

    const stopTimer = embeddingDuration.startTimer({ kind });
    try {
      const output = await trace.getTracer('search').startActiveSpan(
        'search.embedding.generate',
        { attributes: { 'embedding.kind': kind } },
        async (span) => {
          try {
            return await extractor(prefixed, {
              pooling: 'mean',
              normalize: true,
            });
          } finally {
            span.end();
          }
        },
      );

      const vector = Array.from(output.data);

      if (vector.length !== E5_EMBEDDING_DIMS) {
        throw new Error(
          `Embedding dimension mismatch: model returned ${vector.length}, expected ${E5_EMBEDDING_DIMS}`,
        );
      }

      stopTimer({ outcome: 'success' });
      return vector;
    } catch (error) {
      stopTimer({ outcome: 'error' });
      throw error;
    }
  }

  private getExtractor(): Promise<FeatureExtractionPipeline> {
    if (this.extractorPromise === null) {
      this.extractorPromise = this.createExtractor();
    }

    return this.extractorPromise;
  }

  private async createExtractor(): Promise<FeatureExtractionPipeline> {
    const module = (await import('@huggingface/transformers')) as unknown as {
      pipeline: CreateFeatureExtractionPipeline;
      env?: { cacheDir?: string };
    };

    const cacheDir = process.env.SEARCH_EMBEDDING_CACHE_DIR?.trim();

    if (module.env !== undefined && cacheDir !== undefined && cacheDir.length > 0) {
      module.env.cacheDir = cacheDir;
    }

    return module.pipeline('feature-extraction', this.modelName, {
      dtype: 'fp32',
    });
  }
}
