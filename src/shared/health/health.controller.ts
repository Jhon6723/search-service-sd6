import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  SEARCH_INDEX_STORE,
  SearchIndexStore,
} from '../../search/domain/ports/search-index-store.port';

export interface HealthResponse {
  status: 'ok';
  service: string;
}

@Controller('v1/health')
export class HealthController {
  constructor(
    @Inject(SEARCH_INDEX_STORE)
    private readonly indexStore: SearchIndexStore,
  ) {}

  /**
   * Liveness del contrato GET /v1/health (openapi-search-v1.yaml).
   */
  @Get()
  health(): HealthResponse {
    return { status: 'ok', service: 'search-service' };
  }

  /**
   * Readiness contra Elasticsearch, mismo patron del ping de
   * ArtifactStorage en ocr-service: un indice inalcanzable marca el
   * servicio no-ready en vez de fallar perezosamente en la primera
   * consulta.
   */
  @Get('ready')
  async ready(): Promise<{ status: 'ok' }> {
    if (typeof this.indexStore.ping === 'function') {
      try {
        await this.indexStore.ping();
      } catch (error) {
        throw new ServiceUnavailableException({
          status: 'error',
          dependency: 'elasticsearch',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { status: 'ok' };
  }
}
