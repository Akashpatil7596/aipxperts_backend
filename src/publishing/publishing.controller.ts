import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequirePermissions,
  TenantId,
  TenantScoped,
} from '../common/decorators.js';
import { PaginationQueryDto, ParseObjectIdPipe } from '../common/http.js';
import type { JwtPayload } from '../common/request-context.js';
import { ScheduleDto } from './dto/publishing.dto.js';
import { PublishingService } from './publishing.service.js';

@ApiTags('publishing')
@ApiBearerAuth()
@TenantScoped()
@Controller('content/:id')
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  @Post('versions/:versionId/publish')
  @RequirePermissions('publish.publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Publish an approved version now',
    description:
      'Idempotent: publishing the live version again changes nothing and returns alreadyPublished: true. ' +
      'Only this item (this locale) is affected.',
  })
  @ApiOkResponse({ description: '{ content, alreadyPublished }' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Version is not approved' })
  publish(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.publishing.publish(tenantId, id, versionId, {
      actorId: user.sub,
      source: 'manual',
    });
  }

  @Post('versions/:versionId/schedule')
  @RequirePermissions('publish.schedule')
  @ApiOperation({ summary: 'Schedule an approved version for publishing' })
  @ApiCreatedResponse({ description: 'The schedule, pending' })
  @ApiBadRequestResponse({ description: 'runAt is not in the future' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description:
      'Not approved, already published, or the item already has an active schedule',
  })
  schedule(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @Body() dto: ScheduleDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.publishing.schedule(
      tenantId,
      id,
      versionId,
      dto.runAt,
      user.sub,
    );
  }

  @Get('schedules')
  @ApiOperation({ summary: "The item's schedules, newest first" })
  @ApiNotFoundResponse()
  listSchedules(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.publishing.listSchedules(tenantId, id, query);
  }

  @Post('schedules/:scheduleId/cancel')
  @RequirePermissions('publish.schedule')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a pending schedule' })
  @ApiOkResponse({ description: 'The schedule, cancelled' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Schedule is no longer pending' })
  cancel(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('scheduleId', ParseObjectIdPipe) scheduleId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.publishing.cancel(tenantId, id, scheduleId, user.sub);
  }

  @Post('unpublish')
  @RequirePermissions('publish.unpublish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Take the item offline',
    description:
      'Idempotent: returns alreadyUnpublished: true when nothing was live. Other locales stay published.',
  })
  @ApiOkResponse({ description: '{ content, alreadyUnpublished }' })
  @ApiNotFoundResponse()
  unpublish(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.publishing.unpublish(tenantId, id, {
      actorId: user.sub,
      source: 'manual',
    });
  }

  @Get('publications')
  @ApiOperation({ summary: 'Publication history, newest first' })
  @ApiNotFoundResponse()
  listHistory(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.publishing.listHistory(tenantId, id, query);
  }
}
