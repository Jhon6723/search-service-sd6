import { DEFAULT_INDEX_NAME, loadSearchConfig } from './search.config';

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
    });
  });

  it('defaults the index name and port', () => {
    const config = loadSearchConfig(baseEnv);

    expect(config.indexName).toBe(DEFAULT_INDEX_NAME);
    expect(config.port).toBe(3000);
  });

  it.each([
    'ELASTICSEARCH_NODE',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'JWKS_URI',
  ] as const)('fails closed when %s is missing', (name) => {
    const env = { ...baseEnv };
    delete env[name];

    expect(() => loadSearchConfig(env)).toThrow(`${name} is required`);
  });
});
