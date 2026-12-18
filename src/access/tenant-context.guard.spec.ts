import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Model } from 'mongoose';
import { TENANT_SCOPED_KEY } from '../common/decorators.js';
import type { AppRequest } from '../common/request-context.js';
import type { Tenant } from '../tenants/schemas/tenant.schema.js';
import { TenantContextGuard } from './tenant-context.guard.js';
import { httpContext, reflectorWith } from './testing.js';

const TENANT_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

function setup(
  scoped: boolean,
  existingTenants: string[] = [TENANT_A, TENANT_B],
) {
  const tenants = {
    exists: vi.fn(({ _id }: { _id: string }) =>
      Promise.resolve(existingTenants.includes(_id) ? { _id } : null),
    ),
  };
  const guard = new TenantContextGuard(
    reflectorWith({ [TENANT_SCOPED_KEY]: scoped }),
    tenants as unknown as Model<Tenant>,
  );
  return { guard, tenants };
}

const tenantUser = { sub: 'u1', tenantId: TENANT_A, isSuperAdmin: false };
const superAdmin = { sub: 'sa', tenantId: null, isSuperAdmin: true };

describe('TenantContextGuard', () => {
  it('uses the JWT tenant for tenant users and ignores X-Tenant-Id', async () => {
    const { guard, tenants } = setup(true);
    const request: Partial<AppRequest> = {
      user: tenantUser,
      headers: { 'x-tenant-id': TENANT_B },
    };

    await expect(guard.canActivate(httpContext(request))).resolves.toBe(true);
    expect(request.tenantId).toBe(TENANT_A);
    expect(tenants.exists).not.toHaveBeenCalled();
  });

  it('rejects a tenant user with no tenant in the token', async () => {
    const { guard } = setup(true);
    const request = { user: { ...tenantUser, tenantId: null }, headers: {} };

    await expect(
      guard.canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires X-Tenant-Id from a Super Admin on tenant-scoped routes', async () => {
    const { guard } = setup(true);
    const request = { user: superAdmin, headers: {} };

    await expect(
      guard.canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets a Super Admin through without a tenant on platform routes', async () => {
    const { guard } = setup(false);
    const request: Partial<AppRequest> = { user: superAdmin, headers: {} };

    await expect(guard.canActivate(httpContext(request))).resolves.toBe(true);
    expect(request.tenantId).toBeUndefined();
  });

  it('rejects a malformed X-Tenant-Id', async () => {
    const { guard } = setup(true);
    const request = { user: superAdmin, headers: { 'x-tenant-id': 'acme' } };

    await expect(
      guard.canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an X-Tenant-Id that does not exist', async () => {
    const { guard } = setup(true, [TENANT_A]);
    const request = { user: superAdmin, headers: { 'x-tenant-id': TENANT_B } };

    await expect(
      guard.canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sets the tenant a Super Admin selected', async () => {
    const { guard } = setup(true);
    const request: Partial<AppRequest> = {
      user: superAdmin,
      headers: { 'x-tenant-id': TENANT_B },
    };

    await expect(guard.canActivate(httpContext(request))).resolves.toBe(true);
    expect(request.tenantId).toBe(TENANT_B);
  });
});
