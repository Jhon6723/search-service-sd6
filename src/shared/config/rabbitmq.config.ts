import { requireEnv } from './env.validation';

export const RABBITMQ_CONFIG = Symbol('RABBITMQ_CONFIG');

export interface RabbitMqConfig {
  url: string;
}

/**
 * Configuracion del broker del indexador. Fallo cerrado: sin RABBITMQ_URL
 * el entrypoint del indexador no tiene sentido y no debe arrancar.
 */
export function validateRabbitMqConfig(
  env: NodeJS.ProcessEnv = process.env,
): RabbitMqConfig {
  return {
    url: requireEnv('RABBITMQ_URL', env.RABBITMQ_URL),
  };
}
