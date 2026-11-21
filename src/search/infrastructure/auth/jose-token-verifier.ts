import { Inject, Injectable } from '@nestjs/common';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
} from 'jose';
import type {
  JSONWebKeySet,
  JWTPayload,
  JWTVerifyGetKey,
} from 'jose';
import {
  SEARCH_CONFIG,
  SearchConfig,
} from '../../../shared/config/search.config';
import {
  AuthUnavailableError,
  InvalidTokenError,
} from '../../domain/errors/auth.errors';
import {
  TokenVerifier,
  VerifiedIdentity,
} from '../../domain/ports/token-verifier.port';

const CLOCK_TOLERANCE_SECONDS = 30;
const NUMERIC_USER_ID_CLAIMS = [
  'user_id',
  'paperless_user_id',
  'userId',
] as const;

function readStringProperty(
  value: unknown,
  property: string,
): string | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }

  const candidate = (value as Record<string, unknown>)[property];

  return typeof candidate === 'string' ? candidate : undefined;
}

function isKeySourceFailure(error: unknown): boolean {
  const code = readStringProperty(error, 'code');

  if (
    code === 'ERR_JWKS_NO_MATCHING_KEY' ||
    code === 'ERR_JWKS_MULTIPLE_MATCHING_KEYS'
  ) {
    return false;
  }

  if (code !== undefined && code.startsWith('ERR_JWKS_')) {
    return true;
  }

  if (code === 'ERR_JWK_INVALID') {
    return true;
  }

  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN'
  ) {
    return true;
  }

  const name = readStringProperty(error, 'name');

  if (name === 'JWKSTimeout' || name === 'JWKSInvalid') {
    return true;
  }

  const message = readStringProperty(error, 'message')?.toLowerCase() ?? '';

  return (
    message.includes('expected 200 ok from the json web key set') ||
    message.includes('failed to parse the json web key set') ||
    message.includes('json web key set malformed') ||
    message.includes('unsupported url protocol') ||
    message.includes('fetch failed') ||
    message.includes('econnrefused') ||
    message.includes('econnreset') ||
    message.includes('enotfound') ||
    message.includes('etimedout') ||
    message.includes('socket hang up')
  );
}

function readScopes(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }

  return value.split(/\s+/).filter((scope) => scope.length > 0);
}

function readStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    return [value];
  }

  return [];
}

function readRealmRoles(payload: JWTPayload): string[] {
  const realmAccess = payload['realm_access'];

  if (typeof realmAccess !== 'object' || realmAccess === null) {
    return [];
  }

  return readStringArray(
    (realmAccess as Record<string, unknown>)['roles'],
  );
}

function readNumericUserId(payload: JWTPayload): number | undefined {
  for (const claim of NUMERIC_USER_ID_CLAIMS) {
    const value = payload[claim];

    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      return value;
    }

    if (typeof value === 'string' && /^\d+$/.test(value)) {
      const parsed = Number(value);

      if (Number.isSafeInteger(parsed)) {
        return parsed;
      }
    }
  }

  return undefined;
}

function readClientId(payload: JWTPayload): string | undefined {
  if (typeof payload.azp === 'string') {
    return payload.azp;
  }

  const clientId = payload['client_id'];

  if (typeof clientId === 'string') {
    return clientId;
  }

  return typeof payload.sub === 'string' ? payload.sub : undefined;
}

function toIdentity(payload: JWTPayload): VerifiedIdentity {
  const userId = readNumericUserId(payload);

  return {
    sub: typeof payload.sub === 'string' ? payload.sub : '',
    clientId: readClientId(payload),
    scopes: readScopes(payload.scope),
    groups: readStringArray(payload['groups']),
    realmRoles: readRealmRoles(payload),
    ...(userId !== undefined ? { userId } : {}),
    claims: { ...payload },
  };
}

/**
 * Adaptador jose del puerto TokenVerifier. Verifica RS256 contra JWKS
 * remoto o inline, con issuer, audience, exp y tolerancia de reloj.
 */
@Injectable()
export class JoseTokenVerifier implements TokenVerifier {
  private jwks?: JWTVerifyGetKey;

  constructor(
    @Inject(SEARCH_CONFIG)
    private readonly config: SearchConfig,
  ) {}

  async verify(token: string): Promise<VerifiedIdentity> {
    const jwks = this.resolveJwks();

    try {
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ['RS256'],
        issuer: this.config.jwtIssuer,
        audience: this.config.jwtAudience,
        requiredClaims: ['exp'],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });

      return toIdentity(payload);
    } catch (error) {
      if (isKeySourceFailure(error)) {
        throw new AuthUnavailableError(
          'Unable to obtain JWT verification keys',
          { cause: error },
        );
      }

      throw new InvalidTokenError('Invalid or expired access token', {
        cause: error,
      });
    }
  }

  private resolveJwks(): JWTVerifyGetKey {
    if (this.jwks !== undefined) {
      return this.jwks;
    }

    try {
      if (this.config.jwksJson !== undefined) {
        const parsed: unknown = JSON.parse(this.config.jwksJson);
        this.jwks = createLocalJWKSet(parsed as JSONWebKeySet);
        return this.jwks;
      }

      if (this.config.jwksUri !== undefined) {
        this.jwks = createRemoteJWKSet(
          new URL(this.config.jwksUri),
          {
            cooldownDuration: this.config.jwksCooldownMs,
            cacheMaxAge: this.config.jwksCacheMaxAgeMs,
          },
        );
        return this.jwks;
      }

      throw new AuthUnavailableError('No JWT key source configured');
    } catch (error) {
      if (error instanceof AuthUnavailableError) {
        throw error;
      }

      throw new AuthUnavailableError(
        'Unable to initialize the JWT key source',
        { cause: error },
      );
    }
  }
}
