import { Module } from '@nestjs/common';
import { SearchApiModule } from './search/presentation/search-api.module';
import { AdminApiModule } from './search/presentation/admin-api.module';
import { HealthModule } from './shared/health/health.module';

@Module({
  imports: [HealthModule, SearchApiModule, AdminApiModule],
})
export class AppModule {}
