import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { duplicateKeyError, query } from '../access/testing.js';
import type { JwtPayload } from '../common/request-context.js';
import type { AuditService } from '../audit/audit.service.js';
import type { Role } from '../roles/schemas/role.schema.js';
import type { User } from './schemas/user.schema.js';
import { UsersService } from './users.service.js';

const TENANT_A = new Types.ObjectId().toString();
const USER_ID = new Types.ObjectId().toString();
const ROLE_ID = new Types.ObjectId().toString();
const admin: JwtPayload = {
  sub: new Types.ObjectId().toString(),
  tenantId: TENANT_A,
  isSuperAdmin: false,
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(USER_ID),
    email: 'editor@acme.test',
    name: 'Editor',
    tenantId: new Types.ObjectId(TENANT_A),
    roleId: { _id: new Types.ObjectId(ROLE_ID), name: 'Editor' },
    ...overrides,
  };
}

function setup({
  found = true,
  roleInTenant = true,
}: { found?: boolean; roleInTenant?: boolean } = {}) {
  const doc = {
    _id: new Types.ObjectId(USER_ID),
    roleId: new Types.ObjectId(ROLE_ID),
    save: vi.fn(() => Promise.resolve()),
  } as Record<string, any>;
  const users = {
    find: vi.fn(() => query([row()])),
    // findOne serves both get() (a lean query) and update() (a document).
    findOne: vi.fn(() =>
      Object.assign(
        Promise.resolve(found ? doc : null),
        query(found ? row() : null),
      ),
    ),
    countDocuments: vi.fn(() => Promise.resolve(1)),
    create: vi.fn(() => Promise.resolve({ _id: new Types.ObjectId(USER_ID) })),
    deleteOne: vi.fn(() => Promise.resolve({ deletedCount: found ? 1 : 0 })),
  };
  const roles = {
    exists: vi.fn(() =>
      Promise.resolve(roleInTenant ? { _id: ROLE_ID } : null),
    ),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new UsersService(
    users as unknown as Model<User>,
    roles as unknown as Model<Role>,
    audit as unknown as AuditService,
  );
  return { service, users, roles, doc, audit };
}

describe('UsersService tenant isolation', () => {
  it('lists only users of the context tenant', async () => {
    const { service, users } = setup();
    const result = await service.list(TENANT_A, { page: 1, limit: 20 });

    expect(users.find).toHaveBeenCalledWith({ tenantId: TENANT_A });
    expect(users.countDocuments).toHaveBeenCalledWith({ tenantId: TENANT_A });
    expect(result.items[0]).toMatchObject({
      id: USER_ID,
      role: { id: ROLE_ID, name: 'Editor' },
    });
    expect(result.items[0]).not.toHaveProperty('passwordHash');
  });

  it('returns 404 for a user id of another tenant', async () => {
    const { service, users } = setup({ found: false });

    await expect(service.get(TENANT_A, USER_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(users.findOne).toHaveBeenCalledWith({
      _id: USER_ID,
      tenantId: TENANT_A,
    });
  });

  it('returns 404 when updating a user of another tenant', async () => {
    const { service, users } = setup({ found: false });

    await expect(
      service.update(TENANT_A, USER_ID, { name: 'x' }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(users.findOne).toHaveBeenCalledWith({
      _id: USER_ID,
      tenantId: TENANT_A,
    });
  });

  it('returns 404 when deleting a user of another tenant', async () => {
    const { service, users } = setup({ found: false });

    await expect(
      service.remove(TENANT_A, USER_ID, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(users.deleteOne).toHaveBeenCalledWith({
      _id: USER_ID,
      tenantId: TENANT_A,
    });
  });

  it('refuses to create a user with a role from another tenant', async () => {
    const { service, users, roles } = setup({ roleInTenant: false });

    await expect(
      service.create(TENANT_A, {
        email: 'new@acme.test',
        name: 'New',
        password: 'Password@123',
        roleId: ROLE_ID,
      }),
    ).rejects.toThrow(new NotFoundException('Role not found'));
    expect(roles.exists).toHaveBeenCalledWith({
      _id: ROLE_ID,
      tenantId: TENANT_A,
    });
    expect(users.create).not.toHaveBeenCalled();
  });

  it('creates the user in the context tenant with a hashed password', async () => {
    const { service, users } = setup();
    await service.create(TENANT_A, {
      email: 'new@acme.test',
      name: 'New',
      password: 'Password@123',
      roleId: ROLE_ID,
    });

    const created = (users.create.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >;
    expect(created).toMatchObject({ tenantId: TENANT_A, isSuperAdmin: false });
    expect(created.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(created).not.toHaveProperty('password');
  });

  it('answers 409 for an email already in use', async () => {
    const { service, users } = setup();
    users.create.mockImplementationOnce(() =>
      Promise.reject(duplicateKeyError()),
    );

    await expect(
      service.create(TENANT_A, {
        email: 'taken@acme.test',
        name: 'Dup',
        password: 'Password@123',
        roleId: ROLE_ID,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to move a user to a role of another tenant', async () => {
    const { service, doc } = setup({ roleInTenant: false });
    const otherRole = new Types.ObjectId().toString();

    await expect(
      service.update(TENANT_A, USER_ID, { roleId: otherRole }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('does not let users change their own role', async () => {
    const { service } = setup();
    const self = { ...admin, sub: USER_ID };

    await expect(
      service.update(
        TENANT_A,
        USER_ID,
        { roleId: new Types.ObjectId().toString() },
        self,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not let users delete themselves', async () => {
    const { service, users } = setup();

    await expect(
      service.remove(TENANT_A, admin.sub, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(users.deleteOne).not.toHaveBeenCalled();
  });

  it('audits a role change with the old and new role', async () => {
    const { service, audit, doc } = setup();
    const newRole = new Types.ObjectId().toString();

    await service.update(TENANT_A, USER_ID, { roleId: newRole }, admin);

    expect(doc.save).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      actorId: admin.sub,
      action: 'user.role_changed',
      targetType: 'user',
      targetId: doc._id,
      metadata: { fromRoleId: ROLE_ID, toRoleId: newRole },
    });
  });

  it('writes no audit record when the role is unchanged', async () => {
    const { service, audit } = setup();

    await service.update(
      TENANT_A,
      USER_ID,
      { roleId: ROLE_ID, name: 'Renamed' },
      admin,
    );

    expect(audit.record).not.toHaveBeenCalled();
  });
});
