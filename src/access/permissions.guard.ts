import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PERMISSIONS_KEY, SUPER_ADMIN_KEY } from '../common/decorators.js';
import type { Permission } from '../common/permissions.js';
import type { AppRequest } from '../common/request-context.js';
import { Role } from '../roles/schemas/role.schema.js';
import { User } from '../users/schemas/user.schema.js';

/**
 * Enforces @SuperAdminOnly() and @RequirePermissions(). Runs after
 * TenantContextGuard.
 *
 * The user's role is read from the database on every request rather than
 * trusted from the token, so a role or permission change applies at once.
 * The role must belong to the request's tenant. Super Admins bypass.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Role.name) private readonly roles: Model<Role>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const request = context.switchToHttp().getRequest<AppRequest>();
    const caller = request.user;

    if (this.reflector.getAllAndOverride<boolean>(SUPER_ADMIN_KEY, targets)) {
      if (!caller?.isSuperAdmin) {
        throw new ForbiddenException('Super Admin only');
      }
      return true;
    }

    const required = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      targets,
    );
    if (!required) return true;

    if (!caller) throw new ForbiddenException();
    if (caller.isSuperAdmin) return true;

    const user = await this.users
      .findById(caller.sub)
      .select('tenantId roleId')
      .lean();
    if (!user?.tenantId || user.tenantId.toString() !== request.tenantId) {
      throw new ForbiddenException('No access to this tenant');
    }

    const role = await this.roles
      .findOne({ _id: user.roleId, tenantId: user.tenantId })
      .select('permissions')
      .lean();
    const granted = new Set(role?.permissions ?? []);
    const missing = required.filter((p) => !granted.has(p));
    if (missing.length > 0) {
      throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);
    }
    return true;
  }
}
