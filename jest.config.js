module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testMatch: ['**/*.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '\\.e2e-spec\\.ts$'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.module.ts',
    '!src/main.ts',
    '!src/indexer/main.ts',
  ],
  transform: {
    '^.+\\.[tj]sx?$': [
      'ts-jest',
      {
        // Node16 is a hybrid kind; isolatedModules is incompatible with
        // emitDecoratorMetadata (NestJS DI), so suppress the notice instead.
        diagnostics: { ignoreCodes: [151002] },
      },
    ],
  },
};
