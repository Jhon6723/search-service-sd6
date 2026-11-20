/**
 * Error tipado de Elasticsearch. El status permite clasificar el fallo
 * sin depender del texto del mensaje: 4xx de request/mapeo es permanente,
 * 408/409/425/429 y 5xx son transitorios.
 */
export class ElasticsearchRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly path?: string,
  ) {
    super(message);
    this.name = 'ElasticsearchRequestError';
  }
}

export function isPermanentElasticsearchStatus(status: number): boolean {
  if (status < 400 || status >= 500) {
    return false;
  }

  return ![408, 409, 425, 429].includes(status);
}
