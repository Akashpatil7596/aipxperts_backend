import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { TenantId, TenantScoped } from '../common/decorators.js';
import { ListSchedulesQueryDto } from './dto/publishing.dto.js';
import { PublishingService } from './publishing.service.js';

@ApiTags('publishing')
@ApiBearerAuth()
@TenantScoped()
@Controller('schedules')
export class SchedulesController {
  constructor(private readonly publishing: PublishingService) {}

  @Get()
  @ApiOperation({
    summary: "The tenant's publish schedules",
    description:
      'Across all content. Each item carries its content (title, slug, locale), who scheduled it, and for a ' +
      'finished schedule its outcome: the skip reason, or how it finished.',
  })
  @ApiOkResponse({ description: '{ items, total, page, limit }' })
  list(@TenantId() tenantId: string, @Query() query: ListSchedulesQueryDto) {
    return this.publishing.listTenantSchedules(tenantId, query);
  }
}
