import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { JsonLogger } from '../../shared/logging/json.logger';
import { runWithLogContext } from '../../shared/logging/log-context';
import { resolveRequestCorrelationId } from './correlation';
import {
  MappedError,
  normalizeHttpExceptionBody,
  toSearchErrorResponse,
} from './search-error.mapper';

@Catch()
export class SearchExceptionFilter implements ExceptionFilter {
  private readonly logger = new JsonLogger('search-api');

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request>();
    const response = context.getResponse<Response>();
    const correlationId = resolveRequestCorrelationId(request);

    response.setHeader('x-correlation-id', correlationId);

    let mapped: MappedError;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();

      if (
        status < HttpStatus.INTERNAL_SERVER_ERROR ||
        status === HttpStatus.NOT_IMPLEMENTED
      ) {
        response
          .status(status)
          .json(normalizeHttpExceptionBody(exception.getResponse()));
        return;
      }

      mapped =
        status === HttpStatus.SERVICE_UNAVAILABLE
          ? {
              status: HttpStatus.SERVICE_UNAVAILABLE,
              body: {
                error_code: 'SERVICE_UNAVAILABLE',
                message: 'Search service is temporarily unavailable',
              },
            }
          : {
              status: HttpStatus.INTERNAL_SERVER_ERROR,
              body: {
                error_code: 'INTERNAL_ERROR',
                message: 'An unexpected error occurred',
              },
            };
    } else {
      mapped = toSearchErrorResponse(exception);
    }

    runWithLogContext({ correlationId }, () => {
      this.logger.error(
        {
          message:
            mapped.status === HttpStatus.SERVICE_UNAVAILABLE
              ? 'Search backend unavailable'
              : 'Unexpected error while serving search request',
          detail: this.describe(exception),
        },
        undefined,
        'SearchExceptionFilter',
      );
    });

    response.status(mapped.status).json(mapped.body);
  }

  private describe(error: unknown): unknown {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
      };
    }

    return error;
  }
}
