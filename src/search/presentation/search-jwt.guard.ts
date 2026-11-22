import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Request } from 'express';
import {
  SEARCH_ADMIN_SCOPE,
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
    @Optional()
    private readonly requiredScope: string = SEARCH_SCOPE,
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

    if (!identity.scopes.includes(this.requiredScope)) {
      throw new HttpException(
        {
          error_code: 'INSUFFICIENT_SCOPE',
          message: `The '${this.requiredScope}' scope is required`,
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    request.authIdentity = identity;
    return true;
  }
}

/**
 * Guard de los endpoints administrativos: exige el scope search:admin
 * (reindexacion y reconciliacion), distinto del scope search de la API
 * de consulta. Subclase con token propio para que cada modulo resuelva
 * su instancia sin ambiguedad.
 */
@Injectable()
export class SearchAdminJwtGuard extends SearchJwtGuard {
  constructor(
    @Inject(TOKEN_VERIFIER)
    verifier: TokenVerifier,
  ) {
    super(verifier, SEARCH_ADMIN_SCOPE);
  }
}
