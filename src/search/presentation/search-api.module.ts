import { Module } from '@nestjs/common';
import { SearchDocumentsUseCase } from '../application/use-cases/search-documents.use-case';
import { SuggestDocumentsUseCase } from '../application/use-cases/suggest-documents.use-case';
import { SearchModule } from '../search.module';
import { SearchController } from './search.controller';
import { JoseTokenVerifier } from '../infrastructure/auth/jose-token-verifier';
import { TOKEN_VERIFIER } from '../domain/ports/token-verifier.port';

@Module({
  imports: [SearchModule],
  controllers: [SearchController],
  providers: [
    SearchDocumentsUseCase,
    SuggestDocumentsUseCase,
    {
      provide: TOKEN_VERIFIER,
      useClass: JoseTokenVerifier,
    },
  ],
})
export class SearchApiModule {}
