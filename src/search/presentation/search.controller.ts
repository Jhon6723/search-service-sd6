import {
  Controller,
  Get,
  NotImplementedException,
  Query,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { runWithLogContext } from '../../shared/logging/log-context';
import { SearchDocumentsUseCase } from '../application/use-cases/search-documents.use-case';
import { SuggestDocumentsUseCase } from '../application/use-cases/suggest-documents.use-case';
import {
  SearchResponseDto,
  SuggestResponseDto,
} from '../domain/types/search.types';
import { resolveRequestCorrelationId } from './correlation';
import { SearchExceptionFilter } from './search-exception.filter';
import {
  parseSearchQuery,
  parseSuggestQuery,
} from './search-query-params';

@Controller('v1')
@UseFilters(SearchExceptionFilter)
export class SearchController {
  constructor(
    private readonly searchDocuments: SearchDocumentsUseCase,
    private readonly suggestDocuments: SuggestDocumentsUseCase,
  ) {}

  // TODO(#4 prompt 2): add the JWT guard and permission filtering.
  @Get('search')
  search(
    @Query() query: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SearchResponseDto> {
    const correlationId = resolveRequestCorrelationId(request);
    response.setHeader('x-correlation-id', correlationId);

    return runWithLogContext({ correlationId }, () => {
      const parsed = parseSearchQuery(query);

      if (parsed.params.mode !== 'fulltext') {
        throw new NotImplementedException({
          error_code: 'NOT_IMPLEMENTED',
          message: `Search mode '${parsed.params.mode}' is not implemented`,
        });
      }

      if (parsed.engine !== 'elasticsearch') {
        throw new NotImplementedException({
          error_code: 'NOT_IMPLEMENTED',
          message: `Search engine '${parsed.engine}' is not implemented`,
        });
      }

      return this.searchDocuments.execute(parsed.params);
    });
  }

  // TODO(#4 prompt 2): add the JWT guard.
  @Get('suggest')
  suggest(
    @Query() query: Record<string, unknown>,
    @Req() request: Request,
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

      return this.suggestDocuments.execute(parsed.prefix, parsed.limit);
    });
  }
}
