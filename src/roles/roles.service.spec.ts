import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { duplicateKeyError, query } from '../access/testing.js';
import type { AuditService } from '../audit/audit.service.js';
import type { JwtPayload } from '../common/request-context.js';
import type { User } from '../users/schemas/user.schema.js';
import { RolesService } from './roles.service.js';
import type { Role } from './schemas/role.schema.js';

const TENANT_A = new Types.ObjectId().toString();
const ROLE_ID = new Types.ObjectId().toString();
const admin: JwtPayload = {
  sub: new Types.ObjectId().toString(),
  tenantId: TENANT_A,
  isSuperAdmin: false,
};

function setup({
  found = true,
  inUse = false,
  callerRoleId = new Types.ObjectId().toString(),
} = {}) {
  const role = found
    ? { _id: ROLE_ID, name: 'Editor', permissions: ['content.create'] }
    : null;
  const roles = {
    findOne: vi.fn(() => query(role)),
    findOneAndUpdate: vi.fn(() => query(role)),
    exists: vi.fn(() => Promise.resolve(role)),
    findOneAndDelete: vi.fn(() => query(role)),
    create: vi.fn((data: Record<string, unknown>) =>
      Promise.resolve({
        _id: ROLE_ID,
        ...data,
        toObject() {
          return { _id: ROLE_ID, ...data };
        },
      }),
    ),
  };
  const users = {
    exists: vi.fn(() => Promise.resolve(inUse ? { _id: 'u' } : null)),
    findOne: vi.fn(() => query({ roleId: new Types.ObjectId(callerRoleId) })),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new RolesService(
    roles as unknown as Model<Role>,
    users as unknown as Model<User>,
    audit as unknown as AuditService,
  );
  return { service, roles, users, audit };
}

describe('RolesService', () => {
  it('returns 404 for a role id of another tenant', async () => {
    const { service, roles } = setup({ found: false });

    await expect(service.get(TENANT_A, ROLE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(roles.findOne).toHaveBeenCalledWith({
      _id: ROLE_ID,
      tenantId: TENANT_A,
    });
  });

  it('edits permissions only within the context tenant', async () => {
    const { service, roles } = setup();
    await service.update(
      TENANT_A,
      ROLE_ID,
      { permissions: ['content.create', 'review.submit'] },
      admin,
    );

    expect(roles.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ROLE_ID, tenantId: TENANT_A },
      { $set: { permissions: ['content.create', 'review.submit'] } },
      expect.objectContaining({ runValidators: true }),
    );
  });

  it('returns 404 when editing a role of another tenant', async () => {
    const { service } = setup({ found: false });

    await expect(
      service.update(TENANT_A, ROLE_ID, { name: 'x' }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 409 for a duplicate role name', async () => {
    const { service, roles } = setup();
    roles.findOneAndUpdate.mockReturnValueOnce({
      ...query(null),
      lean: () => Promise.reject(duplicateKeyError()),
    });

    await expect(
      service.update(TENANT_A, ROLE_ID, { name: 'Admin' }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('stops users removing users.manage from their own role', async () => {
    const { service, roles } = setup({ callerRoleId: ROLE_ID });

    await expect(
      service.update(
        TENANT_A,
        ROLE_ID,
        { permissions: ['content.create'] },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(roles.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('lets a Super Admin edit any role in the tenant', async () => {
    const { service, users } = setup({ callerRoleId: ROLE_ID });
    const superAdmin = { sub: 'sa', tenantId: null, isSuperAdmin: true };

    await expect(
      service.update(TENANT_A, ROLE_ID, { permissions: [] }, superAdmin),
    ).resolves.toBeTruthy();
    expect(users.findOne).not.toHaveBeenCalled();
  });

  it('refuses to delete a role still assigned to users', async () => {
    const { service, roles, users } = setup({ inUse: true });

    await expect(
      service.remove(TENANT_A, ROLE_ID, admin),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(users.exists).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      roleId: ROLE_ID,
    });
    expect(roles.findOneAndDelete).not.toHaveBeenCalled();
  });

  it('returns 404 when deleting a role of another tenant', async () => {
    const { service, roles } = setup({ found: false });

    await expect(
      service.remove(TENANT_A, ROLE_ID, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(roles.exists).toHaveBeenCalledWith({
      _id: ROLE_ID,
      tenantId: TENANT_A,
    });
  });

  it('audits a created role', async () => {
    const { service, audit } = setup();
    await service.create(
      TENANT_A,
      { name: 'Translator', permissions: ['content.edit'] },
      admin,
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        actorId: admin.sub,
        action: 'role.created',
        targetType: 'role',
        targetId: ROLE_ID,
        metadata: { name: 'Translator', permissions: ['content.edit'] },
      }),
    );
  });

  it('audits which permissions an edit added and removed', async () => {
    const { service, audit } = setup();
    await service.update(
      TENANT_A,
      ROLE_ID,
      { permissions: ['review.submit', 'users.manage'] },
      admin,
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.updated',
        metadata: {
          permissionsAdded: ['review.submit', 'users.manage'],
          permissionsRemoved: ['content.create'],
          permissions: ['review.submit', 'users.manage'],
        },
      }),
    );
  });

  it('writes no audit record for an edit that changes nothing', async () => {
    const { service, audit } = setup();
    await service.update(
      TENANT_A,
      ROLE_ID,
      { name: 'Editor', permissions: ['content.create'] },
      { ...admin, isSuperAdmin: true },
    );

    expect(audit.record).not.toHaveBeenCalled();
  });

  it('audits a deleted role with what it held', async () => {
    const { service, roles, audit } = setup();
    await service.remove(TENANT_A, ROLE_ID, admin);

    expect(roles.findOneAndDelete).toHaveBeenCalledWith({
      _id: ROLE_ID,
      tenantId: TENANT_A,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.deleted',
        metadata: { name: 'Editor', permissions: ['content.create'] },
      }),
    );
  });
});
