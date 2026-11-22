import { SearchQueryStore } from '../../domain/ports/search-query-store.port';
import { SuggestResponseDto } from '../../domain/types/search.types';
import { SuggestDocumentsUseCase } from './suggest-documents.use-case';

describe('SuggestDocumentsUseCase', () => {
  const response: SuggestResponseDto = {
    engine: 'elasticsearch',
    prefix: 'Poliza',
    took_ms: 1,
    suggestions: [],
  };

  it('delegates the prefix and limit to the SearchQueryStore port', async () => {
    const store: SearchQueryStore = {
      search: jest.fn(),
      suggest: jest.fn().mockResolvedValue(response),
      listIndexedIds: jest.fn(),
    };
    const useCase = new SuggestDocumentsUseCase(store);

    await expect(useCase.execute('Poliza', 3)).resolves.toBe(response);
    expect(store.suggest).toHaveBeenCalledWith('Poliza', 3, undefined);
  });
});
