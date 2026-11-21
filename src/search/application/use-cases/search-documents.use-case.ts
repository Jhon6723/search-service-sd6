import { Inject, Injectable } from '@nestjs/common';
import {
  SEARCH_QUERY_STORE,
  SearchAccessContext,
  SearchQueryStore,
} from '../../domain/ports/search-query-store.port';
import {
  SearchQueryParams,
  SearchResponseDto,
} from '../../domain/types/search.types';

@Injectable()
export class SearchDocumentsUseCase {
  constructor(
    @Inject(SEARCH_QUERY_STORE)
    private readonly queryStore: SearchQueryStore,
  ) {}

  execute(
    params: SearchQueryParams,
    access?: SearchAccessContext,
  ): Promise<SearchResponseDto> {
    return this.queryStore.search(params, access);
  }
}
