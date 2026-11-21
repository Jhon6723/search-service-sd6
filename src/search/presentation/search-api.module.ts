import { Module } from '@nestjs/common';
import { SearchDocumentsUseCase } from '../application/use-cases/search-documents.use-case';
import { SuggestDocumentsUseCase } from '../application/use-cases/suggest-documents.use-case';
import { SearchModule } from '../search.module';
import { SearchController } from './search.controller';

@Module({
  imports: [SearchModule],
  controllers: [SearchController],
  providers: [SearchDocumentsUseCase, SuggestDocumentsUseCase],
})
export class SearchApiModule {}
