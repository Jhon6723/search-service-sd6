import { Inject, Injectable } from '@nestjs/common';
import {
  IndexedDocumentsResult,
  IndexedDocumentsWindow,
  SEARCH_QUERY_STORE,
  SearchQueryStore,
} from '../../domain/ports/search-query-store.port';

/**
 * Caso de uso administrativo de la reconciliacion por ventana temporal
 * (poc-busqueda-cap-evaluacion.md 6.3): devuelve los identificadores
 * indexados en un rango de created_at para que ocr-service los compare
 * con sus trabajos SUCCEEDED y re-emita los faltantes.
 */
@Injectable()
export class ListIndexedDocumentsUseCase {
  constructor(
    @Inject(SEARCH_QUERY_STORE)
    private readonly queryStore: SearchQueryStore,
  ) {}

  execute(window: IndexedDocumentsWindow): Promise<IndexedDocumentsResult> {
    return this.queryStore.listIndexedIds(window);
  }
}
