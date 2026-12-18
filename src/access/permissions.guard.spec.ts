import { ForbiddenException } from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { PERMISSIONS_KEY, SUPER_ADMIN_KEY } from '../common/decorators.js';
import type { Permission } from '../common/permissions.js';
import type { AppRequest } from '../common/request-context.js';
import type { Role } from '../roles/schemas/role.schema.js';
import type { User } from '../users/schemas/user.schema.js';
import { PermissionsGuard } from './permissions.guard.js';
import { httpContext, query, reflectorWith } from './testing.js';

const TENANT_A = new Types.ObjectId();
const TENANT_B = new Types.ObjectId();
const ROLE_ID = new Types.ObjectId();

function setup(
  required: Permission[] | undefined,
  rolePermissions: Permission[] | null,
  userTenant = TENANT_A,
) {
  const users = {
    findById: vi.fn(() => query({ tenantId: userTenant, roleId: ROLE_ID })),
  };
  const roles = {
    findOne: vi.fn(() =>
      query(rolePermissions && { permissions: rolePermissions }),
    ),
  };
  const guard = new PermissionsGuard(
    reflectorWith({ [PERMISSIONS_KEY]: required }),
    users as unknown as Model<User>,
    roles as unknown as Model<Role>,
  );
  return { guard, users, roles };
}

function request(isSuperAdmin = false): Partial<AppRequest> {
  return {
    user: { sub: 'u1', tenantId: TENANT_A.toString(), isSuperAdmin },
    tenantId: TENANT_A.toString(),
  };
}

describe('PermissionsGuard', () => {
  it('allows routes without @RequirePermissions()', async () => {
    const { guard, users } = setup(undefined, []);
    await expect(guard.canActivate(httpContext(request()))).resolves.toBe(true);
    expect(users.findById).not.toHaveBeenCalled();
  });

  it('lets a Super Admin bypass the role check', async () => {
    const { guard, users } = setup(['users.manage'], []);
    await expect(guard.canActivate(httpContext(request(true)))).resolves.toBe(
      true,
    );
    expect(users.findById).not.toHaveBeenCalled();
  });

  it('allows a user whose role holds every required permission', async () => {
    const { guard, roles } = setup(
      ['content.create', 'content.edit'],
      ['content.create', 'content.edit', 'review.submit'],
    );
    await expect(guard.canActivate(httpContext(request()))).resolves.toBe(true);
    // The role lookup is constrained to the user's tenant.
    expect(roles.findOne).toHaveBeenCalledWith({
      _id: ROLE_ID,
      tenantId: TENANT_A,
    });
  });

  it('rejects a user missing one of the required permissions', async () => {
    const { guard } = setup(['review.approve'], ['review.submit']);
    await expect(guard.canActivate(httpContext(request()))).rejects.toThrow(
      new ForbiddenException('Missing permission: review.approve'),
    );
  });

  it('rejects when the role is not found in the tenant', async () => {
    const { guard } = setup(['content.create'], null);
    await expect(
      guard.canActivate(httpContext(request())),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a user who no longer belongs to the request tenant', async () => {
    const { guard } = setup(['content.create'], ['content.create'], TENANT_B);
    await expect(guard.canActivate(httpContext(request()))).rejects.toThrow(
      new ForbiddenException('No access to this tenant'),
    );
  });
});

describe('PermissionsGuard with @SuperAdminOnly()', () => {
  const guard = new PermissionsGuard(
    reflectorWith({ [SUPER_ADMIN_KEY]: true }),
    {} as Model<User>,
    {} as Model<Role>,
  );

  it('rejects tenant users, even tenant admins', async () => {
    await expect(guard.canActivate(httpContext(request()))).rejects.toThrow(
      new ForbiddenException('Super Admin only'),
    );
  });

  it('allows a Super Admin', async () => {
    await expect(guard.canActivate(httpContext(request(true)))).resolves.toBe(
      true,
    );
  });
});
