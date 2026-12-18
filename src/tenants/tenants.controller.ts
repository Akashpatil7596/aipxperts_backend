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
  ApiTags,
} from '@nestjs/swagger';
import { SuperAdminOnly } from '../common/decorators.js';
import { PaginationQueryDto, ParseObjectIdPipe } from '../common/http.js';
import { CreateTenantDto, UpdateTenantDto } from './dto/tenant.dto.js';
import { TenantsService } from './tenants.service.js';

@ApiTags('tenants')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'Caller is not a Super Admin' })
@SuperAdminOnly()
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Get()
  list(@Query() query: PaginationQueryDto) {
    return this.tenants.list(query);
  }

  @Get(':id')
  @ApiNotFoundResponse()
  get(@Param('id', ParseObjectIdPipe) id: string) {
    return this.tenants.get(id);
  }

  @Post()
  @ApiConflictResponse({ description: 'Slug already taken' })
  create(@Body() dto: CreateTenantDto) {
    return this.tenants.create(dto);
  }

  @Patch(':id')
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Slug already taken' })
  update(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateTenantDto,
  ) {
    return this.tenants.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Tenant still has users' })
  remove(@Param('id', ParseObjectIdPipe) id: string) {
    return this.tenants.remove(id);
  }
}
