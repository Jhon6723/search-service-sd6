import {
  Controller,
  Get,
  Inject,
  NotImplementedException,
  Optional,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { runWithLogContext } from '../../shared/logging/log-context';
import { SearchDocumentsUseCase } from '../application/use-cases/search-documents.use-case';
import { SuggestDocumentsUseCase } from '../application/use-cases/suggest-documents.use-case';
import {
  EMBEDDING_PROVIDER,
  EmbeddingProvider,
} from '../domain/ports/embedding-provider.port';
import {
  SearchResponseDto,
  SuggestResponseDto,
} from '../domain/types/search.types';
import { resolveRequestCorrelationId } from './correlation';
import { SearchExceptionFilter } from './search-exception.filter';
import {
  SearchAuthenticatedRequest,
  SearchJwtGuard,
} from './search-jwt.guard';
import { SearchAccessContext } from '../domain/ports/search-query-store.port';
import {
  parseSearchQuery,
  parseSuggestQuery,
} from './search-query-params';

@Controller('v1')
@UseFilters(SearchExceptionFilter)
@UseGuards(SearchJwtGuard)
export class SearchController {
  constructor(
    private readonly searchDocuments: SearchDocumentsUseCase,
    private readonly suggestDocuments: SuggestDocumentsUseCase,
    @Optional()
    @Inject(EMBEDDING_PROVIDER)
    private readonly embeddingProvider?: EmbeddingProvider,
  ) {}

  @Get('search')
  search(
    @Query() query: Record<string, unknown>,
    @Req() request: SearchAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SearchResponseDto> {
    const correlationId = resolveRequestCorrelationId(request);
    response.setHeader('x-correlation-id', correlationId);

    return runWithLogContext({ correlationId }, () => {
      const parsed = parseSearchQuery(query);

      if (
        parsed.params.mode !== 'fulltext' &&
        this.embeddingProvider === undefined
      ) {
        throw new NotImplementedException({
          error_code: 'NOT_IMPLEMENTED',
          message: `Search mode '${parsed.params.mode}' requires a configured embedding provider (SEARCH_SEMANTIC_ENABLED=true)`,
        });
      }

      if (parsed.engine !== 'elasticsearch') {
        throw new NotImplementedException({
          error_code: 'NOT_IMPLEMENTED',
          message: `Search engine '${parsed.engine}' is not implemented`,
        });
      }

      const access: SearchAccessContext = {
        userId: request.authIdentity?.userId,
        groups: request.authIdentity?.groups ?? [],
      };

      return this.searchDocuments.execute(parsed.params, access);
    });
  }

  @Get('suggest')
  suggest(
    @Query() query: Record<string, unknown>,
    @Req() request: SearchAuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SuggestResponseDto> {
    const correlationId = resolveRequestCorrelationId(request);
    response.setHeader('x-correlation-id', correlationId);

    return runWithLogContext({ correlationId }, () => {
      const parsed = parseSuggestQuery(query);

      if (parsed.engine !== 'elasticsearch') {
        throw new NotImplementedException({
          error_code: 'NOT_IMPLEMENTED',
          message: `Search engine '${parsed.engine}' is not implemented`,
        });
      }

      const access: SearchAccessContext = {
        userId: request.authIdentity?.userId,
        groups: request.authIdentity?.groups ?? [],
      };

      return this.suggestDocuments.execute(
        parsed.prefix,
        parsed.limit,
        access,
      );
    });
  }
}
