import { Inject, Injectable } from '@nestjs/common';
import {
  SEARCH_QUERY_STORE,
  SearchAccessContext,
  SearchQueryStore,
} from '../../domain/ports/search-query-store.port';
import { SuggestResponseDto } from '../../domain/types/search.types';

@Injectable()
export class SuggestDocumentsUseCase {
  constructor(
    @Inject(SEARCH_QUERY_STORE)
    private readonly queryStore: SearchQueryStore,
  ) {}

  execute(
    prefix: string,
    limit?: number,
    access?: SearchAccessContext,
  ): Promise<SuggestResponseDto> {
    return this.queryStore.suggest(prefix, limit, access);
  }
}
