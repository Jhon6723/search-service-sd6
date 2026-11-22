import { SearchQueryStore } from '../../domain/ports/search-query-store.port';
import {
  SearchQueryParams,
  SearchResponseDto,
} from '../../domain/types/search.types';
import { SearchDocumentsUseCase } from './search-documents.use-case';

describe('SearchDocumentsUseCase', () => {
  const response: SearchResponseDto = {
    engine: 'elasticsearch',
    mode: 'fulltext',
    query: 'contrato',
    total: 0,
    page: 1,
    page_size: 10,
    took_ms: 1,
    items: [],
  };

  it('delegates the query to the SearchQueryStore port', async () => {
    const store: SearchQueryStore = {
      search: jest.fn().mockResolvedValue(response),
      suggest: jest.fn(),
      listIndexedIds: jest.fn(),
    };
    const useCase = new SearchDocumentsUseCase(store);
    const params: SearchQueryParams = {
      q: 'contrato',
      mode: 'fulltext',
      page: 1,
      page_size: 10,
    };

    await expect(useCase.execute(params)).resolves.toBe(response);
    expect(store.search).toHaveBeenCalledWith(params, undefined);
  });
});
