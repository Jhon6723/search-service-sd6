import { Controller, Get } from '@nestjs/common';

export interface HealthResponse {
  status: 'ok';
  service: string;
}

/**
 * Endpoint inicial del contrato GET /v1/health (openapi-search-v1.yaml).
 * La sonda de readiness contra Elasticsearch se cablea en la issue del
 * indice (search-service#2) junto al adaptador real.
 */
@Controller('v1/health')
export class HealthController {
  @Get()
  health(): HealthResponse {
    return { status: 'ok', service: 'search-service' };
  }
}
