import { Module } from '@nestjs/common';
import { ModelsModule } from '../config/models.module.js';
import { TenantsController } from './tenants.controller.js';
import { TenantsService } from './tenants.service.js';

@Module({
  imports: [ModelsModule],
  controllers: [TenantsController],
  providers: [TenantsService],
})
export class TenantsModule {}
