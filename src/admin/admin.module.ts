import { Module } from '@nestjs/common';
import { DlqAdmin } from './dlq-admin';

@Module({
  providers: [DlqAdmin],
})
export class AdminModule {}
