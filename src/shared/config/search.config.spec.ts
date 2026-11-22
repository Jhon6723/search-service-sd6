import { DEFAULT_INDEX_NAME, DEFAULT_JWKS_CACHE_MAX_AGE_MS, DEFAULT_JWKS_COOLDOWN_MS, loadSearchConfig,
} from './search.config';

const baseEnv: NodeJS.ProcessEnv = {
  ELASTICSEARCH_NODE: 'http://elasticsearch:9200',
  JWT_ISSUER: 'http://keycloak:8080/realms/paperless-ocr',
  JWT_AUDIENCE: 'search-api',
  JWKS_URI: 'http://keycloak:8080/realms/paperless-ocr/protocol/openid-connect/certs',
};

describe('loadSearchConfig', () => {
  it('loads the full configuration from the environment', () => {
    const config = loadSearchConfig({
      ...baseEnv,
      SEARCH_INDEX_NAME: 'custom_index',
      PORT: '4000',
    });

    expect(config).toEqual({
      elasticsearchNode: 'http://elasticsearch:9200',
      indexName: 'custom_index',
      port: 4000,
      jwtIssuer: baseEnv.JWT_ISSUER,
      jwtAudience: 'search-api',
      jwksUri: baseEnv.JWKS_URI,
      jwksJson: undefined,
      jwksCooldownMs: DEFAULT_JWKS_COOLDOWN_MS,
      jwksCacheMaxAgeMs: DEFAULT_JWKS_CACHE_MAX_AGE_MS,
      defaultVisibility: 'restricted',
      semanticEnabled: false,
      embeddingModel: 'intfloat/multilingual-e5-small',
    });
  });

  it('defaults the index name, port and JWKS cache settings', () => {
    const config = loadSearchConfig(baseEnv);

    expect(config.indexName).toBe(DEFAULT_INDEX_NAME);
    expect(config.port).toBe(3000);
    expect(config.jwksCooldownMs).toBe(30_000);
    expect(config.jwksCacheMaxAgeMs).toBe(600_000);
    expect(config.semanticEnabled).toBe(false);
    expect(config.embeddingModel).toBe('intfloat/multilingual-e5-small');
  });

  it('reads the semantic flags from the environment', () => {
    const config = loadSearchConfig({
      ...baseEnv,
      SEARCH_SEMANTIC_ENABLED: 'true',
      SEARCH_EMBEDDING_MODEL: 'intfloat/multilingual-e5-base',
    });

    expect(config.semanticEnabled).toBe(true);
    expect(config.embeddingModel).toBe('intfloat/multilingual-e5-base');
  });

  it.each([['yes'], ['1'], ['TRUE ']])(
    'rejects an invalid SEARCH_SEMANTIC_ENABLED (%p)',
    (value) => {
      expect(() =>
        loadSearchConfig({ ...baseEnv, SEARCH_SEMANTIC_ENABLED: value }),
      ).toThrow("SEARCH_SEMANTIC_ENABLED must be 'true' or 'false'");
    },
  );

  it('reads custom JWKS cooldown and cache max age', () => {
    const config = loadSearchConfig({
      ...baseEnv,
      JWKS_COOLDOWN_MS: '5000',
      JWKS_CACHE_MAX_AGE_MS: '120000',
    });

    expect(config.jwksCooldownMs).toBe(5000);
    expect(config.jwksCacheMaxAgeMs).toBe(120000);
  });

  it.each([
    ['JWKS_COOLDOWN_MS', 'abc'],
    ['JWKS_COOLDOWN_MS', '0'],
    ['JWKS_CACHE_MAX_AGE_MS', '-5'],
  ] as const)('rejects an invalid %s (%s)', (name, value) => {
    expect(() => loadSearchConfig({ ...baseEnv, [name]: value })).toThrow(
      `${name} must be a positive integer`,
    );
  });

  it.each([
    'ELASTICSEARCH_NODE',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
  ] as const)('fails closed when %s is missing', (name) => {
    const env = { ...baseEnv };
    delete env[name];

    expect(() => loadSearchConfig(env)).toThrow(`${name} is required`);
  });

  it('fails closed when neither JWKS_URI nor JWT_JWKS_JSON is set', () => {
    const env = { ...baseEnv };
    delete env.JWKS_URI;
    delete env.JWT_JWKS_JSON;

    expect(() => loadSearchConfig(env)).toThrow(
      'JWKS_URI or JWT_JWKS_JSON is required',
    );
  });

  it('accepts JWT_JWKS_JSON as the only key source', () => {
    const env: NodeJS.ProcessEnv = { ...baseEnv, JWT_JWKS_JSON: '{"keys":[]}' };
    delete env.JWKS_URI;

    const config = loadSearchConfig(env);

    expect(config.jwksJson).toBe('{"keys":[]}');
    expect(config.jwksUri).toBeUndefined();
  });

  it('rejects a JWT_JWKS_JSON that is not valid JSON', () => {
    expect(() =>
      loadSearchConfig({ ...baseEnv, JWT_JWKS_JSON: '{not json' }),
    ).toThrow('JWT_JWKS_JSON must be valid JSON');
  });

  it('rejects a JWT_JWKS_JSON without a keys array', () => {
    expect(() =>
      loadSearchConfig({ ...baseEnv, JWT_JWKS_JSON: '{"foo":1}' }),
    ).toThrow('JWT_JWKS_JSON must be a JWKS JSON document with a keys array');
  });

  it('rejects a JWKS_URI that is not a valid http(s) URL', () => {
    expect(() =>
      loadSearchConfig({ ...baseEnv, JWKS_URI: 'not-a-url' }),
    ).toThrow('JWKS_URI must be a valid URL');
    expect(() =>
      loadSearchConfig({ ...baseEnv, JWKS_URI: 'ftp://keycloak/certs' }),
    ).toThrow('JWKS_URI must use the http or https scheme');
  });
});