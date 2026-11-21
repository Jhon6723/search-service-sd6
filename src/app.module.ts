import { Module } from '@nestjs/common';
import { SearchApiModule } from './search/presentation/search-api.module';
import { HealthModule } from './shared/health/health.module';

@Module({
  imports: [HealthModule, SearchApiModule],
})
export class AppModule {}
