import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermissions, TenantId } from '../common/decorators.js';
import { AuditService } from './audit.service.js';
import { ListAuditQueryDto } from './dto/audit.dto.js';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit.view')
  @ApiOperation({
    summary: "The tenant's audit trail, newest first",
    description:
      'Filter by action, target, actor or time range. actorId is null for actions the system took.',
  })
  @ApiForbiddenResponse({ description: 'Missing audit.view permission' })
  list(@TenantId() tenantId: string, @Query() query: ListAuditQueryDto) {
    return this.audit.list(tenantId, query);
  }
}
