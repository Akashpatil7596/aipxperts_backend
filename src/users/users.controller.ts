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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequirePermissions,
  TenantId,
} from '../common/decorators.js';
import { ParseObjectIdPipe } from '../common/http.js';
import type { JwtPayload } from '../common/request-context.js';
import {
  CreateUserDto,
  ListUsersQueryDto,
  UpdateUserDto,
} from './dto/user.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'Missing users.manage permission' })
@RequirePermissions('users.manage')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(@TenantId() tenantId: string, @Query() query: ListUsersQueryDto) {
    return this.users.list(tenantId, query);
  }

  @Get(':id')
  @ApiNotFoundResponse()
  get(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
  ) {
    return this.users.get(tenantId, id);
  }

  @Post()
  @ApiNotFoundResponse({ description: 'Role not found in the tenant' })
  @ApiConflictResponse({ description: 'Email already in use' })
  create(@TenantId() tenantId: string, @Body() dto: CreateUserDto) {
    return this.users.create(tenantId, dto);
  }

  @Patch(':id')
  @ApiNotFoundResponse({ description: 'User or role not found in the tenant' })
  @ApiConflictResponse({ description: 'Email already in use' })
  @ApiBadRequestResponse({ description: 'Changing your own role' })
  update(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() caller: JwtPayload,
  ) {
    return this.users.update(tenantId, id, dto, caller);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  @ApiBadRequestResponse({ description: 'Deleting your own account' })
  remove(
    @TenantId() tenantId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @CurrentUser() caller: JwtPayload,
  ) {
    return this.users.remove(tenantId, id, caller);
  }
}
