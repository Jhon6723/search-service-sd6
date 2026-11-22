import { generateKeyPair, exportJWK, SignJWT, type KeyLike } from 'jose';

import {
  InvalidTokenError,
  AuthUnavailableError,
} from '../../domain/errors/auth.errors';
import type { SearchConfig } from '../../../shared/config/search.config';
import { JoseTokenVerifier } from './jose-token-verifier';

const ISSUER = 'http://keycloak.test/realms/paperless-ocr';
const AUDIENCE = 'search-api';

function buildConfig(overrides: Partial<SearchConfig> = {}): SearchConfig {
  return {
    elasticsearchNode: 'http://elasticsearch.test:9200',
    indexName: 'paperless_documents_v1',
    port: 9200,
    jwtIssuer: ISSUER,
    jwtAudience: AUDIENCE,
    jwksJson: undefined,
    jwksUri: undefined,
    jwksCooldownMs: 0,
    jwksCacheMaxAgeMs: 0,
    defaultVisibility: 'restricted',
    semanticEnabled: false,
    embeddingModel: 'intfloat/multilingual-e5-small',
    ...overrides,
  };
}

async function buildVerifier(
  overrides: Partial<SearchConfig> = {},
): Promise<{ verifier: JoseTokenVerifier; privateKey: KeyLike }> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', {
    modulusLength: 2048,
  });
  const jwk = await exportJWK(publicKey);

  return {
    verifier: new JoseTokenVerifier(
      buildConfig({ jwksJson: JSON.stringify({ keys: [jwk] }), ...overrides }),
    ),
    privateKey,
  };
}

async function signToken(
  privateKey: KeyLike,
  options: {
    scopes?: string;
    exp?: number;
    nbf?: number;
    iss?: string;
    aud?: string;
    alg?: 'RS256' | 'HS256' | 'none';
    kid?: string;
  } = {},
): Promise<string> {
  let jwt = new SignJWT({
    scope: options.scopes ?? 'search',
    sub: 'user-1',
  })
    .setIssuer(options.iss ?? ISSUER)
    .setAudience(options.aud ?? AUDIENCE);

  if (options.exp !== undefined) {
    jwt = jwt.setExpirationTime(options.exp);
  }

  if (options.nbf !== undefined) {
    jwt = jwt.setNotBefore(options.nbf);
  }

  if (options.alg === 'HS256') {
    return jwt
      .setProtectedHeader({ alg: 'HS256', kid: options.kid })
      .sign(new TextEncoder().encode('shared-secret'));
  }

  if (options.alg === 'none') {
    const header = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT', kid: options.kid ?? 'none' }),
    ).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        scope: options.scopes ?? 'search',
        sub: 'user-1',
        iss: options.iss ?? ISSUER,
        aud: options.aud ?? AUDIENCE,
      }),
    ).toString('base64url');
    return `${header}.${payload}.signature`;
  }

  return jwt
    .setProtectedHeader({ alg: 'RS256', kid: options.kid })
    .sign(privateKey);
}

describe('JoseTokenVerifier', () => {
  it('resuelve la identidad de un token RS256 valido con el scope search', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, {
      scopes: 'search',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });

    const identity = await verifier.verify(token);

    expect(identity.sub).toBe('user-1');
    expect(identity.scopes).toContain('search');
  });

  it('rechaza un token con la firma alterada', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey);
    const tampered =
      token.substring(0, token.length - 1) +
      (token.endsWith('a') ? 'b' : 'a');

    await expect(verifier.verify(tampered)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token con algoritmo none', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, { alg: 'none' });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token firmado con HS256 (solo RS256 permitido)', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, { alg: 'HS256' });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token vencido', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, { exp: 1 });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token con nbf en el futuro', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, {
      nbf: Math.floor(Date.now() / 1000) + 7200,
    });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token con issuer incorrecto', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, { iss: 'http://other.test' });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token con audience incorrecta', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey, { aud: 'other-audience' });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token sin el reclamo exp requerido', async () => {
    const { verifier, privateKey } = await buildVerifier();
    const token = await signToken(privateKey);

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('rechaza un token con kid desconocido en el JWKS', async () => {
    const { verifier } = await buildVerifier();
    const { privateKey: otherPrivateKey } = await generateKeyPair('RS256', {
      modulusLength: 2048,
    });
    const token = await signToken(otherPrivateKey, { kid: 'unknown-kid' });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it('distingue un JWKS remoto caido de un token invalido (503 vs 401)', async () => {
    const { verifier, privateKey } = await buildVerifier({
      jwksUri: 'http://127.0.0.1:1/jwks',
      jwksJson: undefined,
    });
    const token = await signToken(privateKey);

    const error = await swallowed(verifier.verify(token));

    expect(error).toBeInstanceOf(AuthUnavailableError);
    expect(error).not.toBeInstanceOf(InvalidTokenError);
  });
});

async function swallowed(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('expected the verifier to reject');
}
