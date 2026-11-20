export const DEFAULT_PORT = 3000;

const PORT_ERROR = 'PORT must be an integer between 1 and 65535';

export function validatePort(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_PORT;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error(PORT_ERROR);
  }

  const port = Number(value);

  if (port < 1 || port > 65535) {
    throw new Error(PORT_ERROR);
  }

  return port;
}

export function requireEnv(name: string, value: string | undefined): string {
  const trimmed = value?.trim();

  if (trimmed === undefined || trimmed.length === 0) {
    throw new Error(`${name} is required`);
  }

  return trimmed;
}
