import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { IS_PUBLIC_KEY, TENANT_SCOPED_KEY } from '../common/decorators.js';
import { TENANT_HEADER, type AppRequest } from '../common/request-context.js';
import { Tenant } from '../tenants/schemas/tenant.schema.js';

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Resolves `request.tenantId`, the tenant a request acts on.
 *
 * - Tenant users: always the tenant in their JWT. X-Tenant-Id is ignored, so
 *   they cannot reach another tenant by changing a header.
 * - Super Admin: the tenant named in X-Tenant-Id, which must exist. Required
 *   on @TenantScoped() routes, optional elsewhere.
 */
@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectModel(Tenant.name) private readonly tenants: Model<Tenant>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AppRequest>();
    const user = request.user;
    if (!user) return true; // nothing to resolve without a caller

    if (!user.isSuperAdmin) {
      if (!user.tenantId) {
        throw new ForbiddenException('User is not assigned to a tenant');
      }
      request.tenantId = user.tenantId;
      return true;
    }

    const header = request.headers[TENANT_HEADER];
    const scoped = this.reflector.getAllAndOverride<boolean>(
      TENANT_SCOPED_KEY,
      targets,
    );

    if (header === undefined || header === '') {
      if (scoped) {
        throw new BadRequestException(
          'Super Admin must send the X-Tenant-Id header for this route',
        );
      }
      return true;
    }
    if (typeof header !== 'string' || !OBJECT_ID.test(header)) {
      throw new BadRequestException('X-Tenant-Id must be a single tenant id');
    }
    if (!(await this.tenants.exists({ _id: header }))) {
      throw new NotFoundException('Tenant not found');
    }

    request.tenantId = header.toLowerCase();
    return true;
  }
}
