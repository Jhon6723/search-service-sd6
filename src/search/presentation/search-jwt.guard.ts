import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';
import {
  SEARCH_SCOPE,
  TOKEN_VERIFIER,
  TokenVerifier,
  VerifiedIdentity,
} from '../domain/ports/token-verifier.port';

export interface SearchAuthenticatedRequest extends Request {
  authIdentity?: VerifiedIdentity;
}

@Injectable()
export class SearchJwtGuard implements CanActivate {
  constructor(
    @Inject(TOKEN_VERIFIER)
    private readonly verifier: TokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SearchAuthenticatedRequest>();
    const authorization = request.headers.authorization ?? '';

    if (!/^bearer\s/i.test(authorization)) {
      throw new HttpException(
        {
          error_code: 'UNAUTHORIZED',
          message: 'Authorization header with Bearer scheme is required',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const token = authorization.trim().split(/\s+/).slice(1).join(' ');

    const identity: VerifiedIdentity = await this.verifier.verify(token);

    if (!identity.scopes.includes(SEARCH_SCOPE)) {
      throw new HttpException(
        {
          error_code: 'INSUFFICIENT_SCOPE',
          message: `The '${SEARCH_SCOPE}' scope is required`,
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    request.authIdentity = identity;
    return true;
  }
}
