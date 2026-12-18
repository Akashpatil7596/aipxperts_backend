import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { ModelsModule } from '../config/models.module.js';
import { PublishingController } from './publishing.controller.js';
import { PublishingService } from './publishing.service.js';
import { ScheduledPublisher } from './scheduled-publisher.js';
import { SchedulesController } from './schedules.controller.js';

@Module({
  imports: [ModelsModule, AuditModule],
  controllers: [PublishingController, SchedulesController],
  providers: [PublishingService, ScheduledPublisher],
})
export class PublishingModule {}
