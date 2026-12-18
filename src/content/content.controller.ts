import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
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
import { ContentService } from './content.service.js';
import {
  CreateContentDto,
  CreateTranslationDto,
  ListContentQueryDto,
  UpdateContentDto,
} from './dto/content.dto.js';

@ApiTags('content')
@ApiBearerAuth()
@TenantScoped()
@Controller('content')
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Get()
  @ApiOperation({ summary: 'List content (bodies omitted)' })
  list(@TenantId() tenantId: string, @Query() query: ListContentQueryDto) {
    return this.content.list(tenantId, query);
  }

  @Post()
  @RequirePermissions('content.create')
  @ApiCreatedResponse({ description: 'The item, at version 1' })
  @ApiConflictResponse({ description: 'Slug already used in this locale' })
  create(
    @TenantId() tenantId: string,
    @Body() dto: CreateContentDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.content.create(tenantId, dto, user.sub);
  }

  @Get(':id')
  @ApiNotFoundResponse()
  get(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
  ) {
    return this.content.get(tenantId, id);
  }

  @Patch(':id')
  @RequirePermissions('content.edit')
  @ApiOperation({
    summary: 'Edit content',
    description:
      'Creates a new draft version when a field changes; a request that changes nothing creates none. ' +
      'The published version is never affected.',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Slug already used, or a concurrent edit won',
  })
  update(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateContentDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.content.update(tenantId, id, dto, user.sub);
  }

  @Delete(':id')
  @RequirePermissions('content.delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete content (soft)',
    description:
      'Hides the item and frees its slug and locale; its versions are kept. ' +
      'Refused while it is published or scheduled. Other language variants are not affected.',
  })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Published or scheduled' })
  remove(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.content.remove(tenantId, id, user.sub);
  }

  @Get(':id/versions')
  @ApiOperation({ summary: 'Version history, newest first' })
  @ApiNotFoundResponse()
  listVersions(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.content.listVersions(tenantId, id, query);
  }

  @Get(':id/versions/:versionId')
  @ApiNotFoundResponse()
  getVersion(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
  ) {
    return this.content.getVersion(tenantId, id, versionId);
  }

  @Post(':id/versions/:versionId/restore')
  @RequirePermissions('content.restore')
  @ApiOperation({
    summary: 'Restore a version',
    description:
      "Appends a new version holding that version's snapshot. Older versions are kept.",
  })
  @ApiCreatedResponse({ description: 'The item, at its new version' })
  @ApiNotFoundResponse()
  @ApiBadRequestResponse({ description: 'Already matches the current content' })
  @ApiConflictResponse({
    description: 'Its slug is now taken, or a concurrent edit won',
  })
  restore(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('versionId', ParseObjectIdPipe) versionId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.content.restore(tenantId, id, versionId, user.sub);
  }

  @Get(':id/translations')
  @ApiOkResponse({ description: 'Every language variant, this one included' })
  @ApiNotFoundResponse()
  listTranslations(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
  ) {
    return this.content.listTranslations(tenantId, id);
  }

  @Post(':id/translations')
  @RequirePermissions('content.create')
  @ApiCreatedResponse({ description: 'The new variant, at version 1' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'Locale already present in the group, or slug taken',
  })
  createTranslation(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: CreateTranslationDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.content.createTranslation(tenantId, id, dto, user.sub);
  }
}
