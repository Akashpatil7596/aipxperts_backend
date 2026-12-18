import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { duplicateKeyError, query } from '../access/testing.js';
import type { Content } from '../content/schemas/content.schema.js';
import type { Role } from '../roles/schemas/role.schema.js';
import type { User } from '../users/schemas/user.schema.js';
import type { Tenant } from './schemas/tenant.schema.js';
import { TenantsService } from './tenants.service.js';

const TENANT_ID = new Types.ObjectId().toString();

function setup({ exists = true, hasUsers = false, hasContent = false } = {}) {
  const created = { _id: new Types.ObjectId(TENANT_ID), toObject: () => ({}) };
  const tenants = {
    create: vi.fn(() => Promise.resolve(created)),
    findByIdAndUpdate: vi.fn(() => query(exists ? { _id: TENANT_ID } : null)),
    exists: vi.fn(() => Promise.resolve(exists ? { _id: TENANT_ID } : null)),
    deleteOne: vi.fn(() => Promise.resolve({ deletedCount: 1 })),
  };
  const roles = {
    insertMany: vi.fn(() => Promise.resolve([])),
    deleteMany: vi.fn(() => Promise.resolve({ deletedCount: 4 })),
  };
  const users = {
    exists: vi.fn(() => Promise.resolve(hasUsers ? { _id: 'u' } : null)),
  };
  const contents = {
    exists: vi.fn(() => Promise.resolve(hasContent ? { _id: 'c' } : null)),
  };
  const service = new TenantsService(
    tenants as unknown as Model<Tenant>,
    roles as unknown as Model<Role>,
    users as unknown as Model<User>,
    contents as unknown as Model<Content>,
  );
  return { service, tenants, roles };
}

describe('TenantsService', () => {
  it('creates a tenant with self-approval off and the default roles', async () => {
    const { service, tenants, roles } = setup();
    await service.create({ name: 'Initech', slug: 'initech' });

    expect(tenants.create).toHaveBeenCalledWith({
      name: 'Initech',
      slug: 'initech',
      settings: { allowSelfApproval: false },
    });
    const inserted = (roles.insertMany.mock.calls[0] as unknown[])[0] as {
      name: string;
    }[];
    expect(inserted.map((r) => r.name)).toEqual([
      'Admin',
      'Editor',
      'Reviewer',
      'Publisher',
    ]);
  });

  it('answers 409 for a slug already taken', async () => {
    const { service, tenants, roles } = setup();
    tenants.create.mockImplementationOnce(() =>
      Promise.reject(duplicateKeyError()),
    );

    await expect(
      service.create({ name: 'Acme', slug: 'acme' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(roles.insertMany).not.toHaveBeenCalled();
  });

  it('merges settings key by key on update', async () => {
    const { service, tenants } = setup();
    await service.update(TENANT_ID, { settings: { allowSelfApproval: true } });

    expect(tenants.findByIdAndUpdate).toHaveBeenCalledWith(
      TENANT_ID,
      { $set: { 'settings.allowSelfApproval': true } },
      expect.anything(),
    );
  });

  it('returns 404 when updating a missing tenant', async () => {
    const { service } = setup({ exists: false });
    await expect(
      service.update(TENANT_ID, { name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses to delete a tenant that still has users', async () => {
    const { service, tenants } = setup({ hasUsers: true });

    await expect(service.remove(TENANT_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tenants.deleteOne).not.toHaveBeenCalled();
  });

  it('refuses to delete a tenant that still has content', async () => {
    const { service, tenants } = setup({ hasContent: true });

    await expect(service.remove(TENANT_ID)).rejects.toThrow(
      new ConflictException('Tenant still has content; delete it first'),
    );
    expect(tenants.deleteOne).not.toHaveBeenCalled();
  });

  it('deletes an empty tenant together with its roles', async () => {
    const { service, tenants, roles } = setup();
    await service.remove(TENANT_ID);

    expect(tenants.deleteOne).toHaveBeenCalledWith({ _id: TENANT_ID });
    expect(roles.deleteMany).toHaveBeenCalledWith({ tenantId: TENANT_ID });
  });
});
