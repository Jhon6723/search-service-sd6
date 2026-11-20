import { Module } from '@nestjs/common';
import { SearchModule } from '../../search/search.module';
import { HealthController } from './health.controller';

@Module({
  // SearchModule provee SEARCH_INDEX_STORE para la sonda de readiness.
  imports: [SearchModule],
  controllers: [HealthController],
})
export class HealthModule {}
