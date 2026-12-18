import { Module } from '@nestjs/common';
import { ModelsModule } from '../config/models.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  imports: [ModelsModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
