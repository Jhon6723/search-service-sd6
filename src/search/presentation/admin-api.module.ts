import { Module } from '@nestjs/common';
import { ListIndexedDocumentsUseCase } from '../application/use-cases/list-indexed-documents.use-case';
import { ProcessOcrCompletedUseCase } from '../application/use-cases/process-ocr-completed.use-case';
import { TOKEN_VERIFIER } from '../domain/ports/token-verifier.port';
import { JoseTokenVerifier } from '../infrastructure/auth/jose-token-verifier';
import { SearchModule } from '../search.module';
import { AdminController } from './admin.controller';
import { EventsController } from './events.controller';
import { SearchAdminJwtGuard } from './search-jwt.guard';

/**
 * API administrativa: espejo HTTP de eventos y consultas de
 * reconciliacion. Comparte SearchModule (indice + store de eventos
 * procesados) y protege todo con el scope search:admin, distinto del
 * scope search de la API de consulta.
 */
@Module({
  imports: [SearchModule],
  controllers: [EventsController, AdminController],
  providers: [
    ProcessOcrCompletedUseCase,
    ListIndexedDocumentsUseCase,
    {
      provide: TOKEN_VERIFIER,
      useClass: JoseTokenVerifier,
    },
    SearchAdminJwtGuard,
  ],
})
export class AdminApiModule {}
