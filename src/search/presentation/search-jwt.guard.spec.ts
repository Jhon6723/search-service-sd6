import {
  ExecutionContext,
  HttpStatus,
} from '@nestjs/common';
import {
  InvalidTokenError,
  AuthUnavailableError,
} from '../domain/errors/auth.errors';
import {
  TokenVerifier,
  VerifiedIdentity,
} from '../domain/ports/token-verifier.port';
import { SearchJwtGuard, SearchAuthenticatedRequest } from './search-jwt.guard';

function createContext(authorization?: string): ExecutionContext {
  const headers = authorization === undefined ? {} : { authorization };
  const request = { headers };

  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

function baseIdentity(overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity {
  return {
    sub: 'user-1',
    clientId: 'search-api',
    scopes: ['search'],
    groups: [],
    realmRoles: [],
    claims: {},
    ...overrides,
  };
}

async function rejectedError(
  guard: SearchJwtGuard,
  context: ExecutionContext,
): Promise<unknown> {
  try {
    await guard.canActivate(context);
  } catch (error) {
    return error;
  }

  throw new Error('expected the guard to reject');
}

function expectHttpException(
  error: unknown,
  status: number,
  errorCode: string,
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => unknown;
  };

  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse()).toEqual({
    error_code: errorCode,
    message: expect.any(String),
  });
}

describe('SearchJwtGuard', () => {
  let verifier: { verify: jest.Mock };
  let guard: SearchJwtGuard;

  beforeEach(() => {
    verifier = { verify: jest.fn().mockResolvedValue(baseIdentity()) };
    guard = new SearchJwtGuard(verifier as unknown as TokenVerifier);
  });

  it('deja pasar un token valido con el scope search y adjunta la identidad', async () => {
    const context = createContext('Bearer token-valido');
    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(verifier.verify).toHaveBeenCalledWith('token-valido');

    const request = context.switchToHttp().getRequest() as SearchAuthenticatedRequest;
    expect(request.authIdentity).toEqual(baseIdentity());
  });

  it('rechaza peticiones sin header Authorization con 401 UNAUTHORIZED', async () => {
    const context = createContext();
    const error = await rejectedError(guard, context);

    expect(verifier.verify).not.toHaveBeenCalled();
    expectHttpException(error, HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED');
  });

  it('rechaza un esquema no Bearer con 401 UNAUTHORIZED', async () => {
    const context = createContext('Basic abc123');
    const error = await rejectedError(guard, context);

    expect(verifier.verify).not.toHaveBeenCalled();
    expectHttpException(error, HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED');
  });

  it('propaga InvalidTokenError del verificador (401 INVALID_TOKEN en el filtro)', async () => {
    verifier.verify.mockRejectedValueOnce(
      new InvalidTokenError('Invalid or expired access token'),
    );
    const context = createContext('Bearer token-invalido');
    const error = await rejectedError(guard, context);

    expect(error).toBeInstanceOf(InvalidTokenError);
  });

  it('rechaza un token sin el scope search con 401 INSUFFICIENT_SCOPE', async () => {
    verifier.verify.mockResolvedValueOnce(baseIdentity({ scopes: ['ocr'] }));
    const context = createContext('Bearer token-sin-scope');
    const error = await rejectedError(guard, context);

    expectHttpException(error, HttpStatus.UNAUTHORIZED, 'INSUFFICIENT_SCOPE');
    expect(
      (context.switchToHttp().getRequest() as SearchAuthenticatedRequest)
        .authIdentity,
    ).toBeUndefined();
  });

  it('propaga AuthUnavailableError del verificador (503 AUTH_UNAVAILABLE en el filtro)', async () => {
    verifier.verify.mockRejectedValueOnce(
      new AuthUnavailableError('Unable to obtain JWT verification keys'),
    );
    const context = createContext('Bearer token-valido');
    const error = await rejectedError(guard, context);

    expect(error).toBeInstanceOf(AuthUnavailableError);
  });
});
