import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import { TenantId, TenantScoped } from '../common/decorators.js';
import { LOCALE_PATTERN } from '../content/schemas/content.schema.js';
import { DashboardService } from './dashboard.service.js';

export class DashboardQueryDto {
  @ApiPropertyOptional({ example: 'en', description: 'Only this locale' })
  @IsOptional()
  @Matches(LOCALE_PATTERN)
  locale?: string;
}

@ApiTags('dashboard')
@ApiBearerAuth()
@TenantScoped()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('stats')
  @ApiOperation({
    summary: "Content counts for the tenant's dashboard",
    description:
      '`byStatus` counts items by the state of their current version (draft, in_review, approved, ' +
      'rejected, scheduled, published). `scheduled` counts active publish schedules, which also covers ' +
      'schedules for an approved version that is no longer current. `live` counts items with a published ' +
      'version, including those since edited into a new draft.',
  })
  stats(@TenantId() tenantId: string, @Query() query: DashboardQueryDto) {
    return this.dashboard.stats(tenantId, query.locale);
  }
}
