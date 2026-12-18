import {
  applyDecorators,
  BadRequestException,
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Permission } from './permissions.js';
import type { AppRequest, JwtPayload } from './request-context.js';

export const IS_PUBLIC_KEY = 'isPublic';
export const TENANT_SCOPED_KEY = 'tenantScoped';
export const PERMISSIONS_KEY = 'permissions';
export const SUPER_ADMIN_KEY = 'superAdminOnly';

/** Skips JwtAuthGuard (and with it every guard that needs a user). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Platform-level routes: only Super Admins may call them (403 otherwise). */
export const SuperAdminOnly = () => SetMetadata(SUPER_ADMIN_KEY, true);

/**
 * Marks a controller or handler as acting on one tenant's data.
 * Tenant users act on their own tenant; a Super Admin must name one in
 * the X-Tenant-Id header.
 */
export const TenantScoped = () =>
  applyDecorators(
    SetMetadata(TENANT_SCOPED_KEY, true),
    ApiHeader({
      name: 'X-Tenant-Id',
      required: false,
      description:
        'Required for Super Admin: the tenant to act on. Ignored for tenant users.',
    }),
  );

/**
 * Requires every listed permission in the user's tenant role. Permissions
 * only exist within a tenant, so this also makes the route tenant-scoped.
 * Super Admins bypass the check.
 */
export const RequirePermissions = (...permissions: Permission[]) =>
  applyDecorators(TenantScoped(), SetMetadata(PERMISSIONS_KEY, permissions));

/** The active tenant id resolved by TenantContextGuard. */
export const TenantId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const tenantId = ctx.switchToHttp().getRequest<AppRequest>().tenantId;
    if (!tenantId) {
      throw new BadRequestException('A tenant context is required');
    }
    return tenantId;
  },
);

/** The verified JWT claims of the caller. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload =>
    ctx.switchToHttp().getRequest<AppRequest>().user!,
);
