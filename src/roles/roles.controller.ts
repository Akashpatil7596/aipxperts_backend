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
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequirePermissions,
  TenantId,
} from '../common/decorators.js';
import { PaginationQueryDto, ParseObjectIdPipe } from '../common/http.js';
import { PERMISSIONS } from '../common/permissions.js';
import type { JwtPayload } from '../common/request-context.js';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto.js';
import { RolesService } from './roles.service.js';

@ApiTags('roles')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'Missing users.manage permission' })
@RequirePermissions('users.manage')
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @ApiOkResponse({ description: 'Every permission a role can hold' })
  permissions() {
    return PERMISSIONS;
  }

  @Get()
  list(@TenantId() tenantId: string, @Query() query: PaginationQueryDto) {
    return this.roles.list(tenantId, query);
  }

  @Get(':id')
  @ApiNotFoundResponse()
  get(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
  ) {
    return this.roles.get(tenantId, id);
  }

  @Post()
  @ApiConflictResponse({ description: 'Role name already used in the tenant' })
  create(
    @TenantId() tenantId: string,
    @Body() dto: CreateRoleDto,
    @CurrentUser() caller: JwtPayload,
  ) {
    return this.roles.create(tenantId, dto, caller);
  }

  @Patch(':id')
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Role name already used in the tenant' })
  update(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateRoleDto,
    @CurrentUser() caller: JwtPayload,
  ) {
    return this.roles.update(tenantId, id, dto, caller);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Role is still assigned to users' })
  remove(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() caller: JwtPayload,
  ) {
    return this.roles.remove(tenantId, id, caller);
  }
}
