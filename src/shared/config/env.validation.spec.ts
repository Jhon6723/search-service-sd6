import { DEFAULT_PORT, requireEnv, validatePort } from './env.validation';

describe('validatePort', () => {
  it('returns the default port when the variable is absent', () => {
    expect(validatePort(undefined)).toBe(DEFAULT_PORT);
  });

  it('accepts a valid numeric port', () => {
    expect(validatePort('8080')).toBe(8080);
  });

  it.each(['abc', '0', '65536', '-1', '3.5'])(
    'rejects invalid port %s',
    (value) => {
      expect(() => validatePort(value)).toThrow(
        'PORT must be an integer between 1 and 65535',
      );
    },
  );
});

describe('requireEnv', () => {
  it('returns the trimmed value', () => {
    expect(requireEnv('X', '  value  ')).toBe('value');
  });

  it.each([undefined, '', '   '])(
    'fails closed on missing or blank value %j',
    (value) => {
      expect(() => requireEnv('REQUIRED_VAR', value)).toThrow(
        'REQUIRED_VAR is required',
      );
    },
  );
});
