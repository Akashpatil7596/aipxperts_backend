import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcrypt';
import { Types, type Model } from 'mongoose';
import { query } from '../access/testing.js';
import type { JwtPayload } from '../common/request-context.js';
import type { Role } from '../roles/schemas/role.schema.js';
import type { Tenant } from '../tenants/schemas/tenant.schema.js';
import type { User } from '../users/schemas/user.schema.js';
import { AuthService } from './auth.service.js';

const jwt = new JwtService({
  secret: 'test-secret-that-is-at-least-32-bytes!',
});
const tenantId = new Types.ObjectId();
const roleId = new Types.ObjectId();

async function setup(storedUser: 'none' | 'editor') {
  const user =
    storedUser === 'editor'
      ? {
          _id: new Types.ObjectId(),
          email: 'editor@acme.test',
          name: 'Editor',
          isSuperAdmin: false,
          tenantId,
          roleId,
          passwordHash: await bcrypt.hash('Password@123', 4),
        }
      : null;
  const users = {
    findOne: vi.fn(() => query(user)),
    findById: vi.fn(() => query(user)),
  };
  const tenants = {
    findById: vi.fn(() =>
      query({
        _id: tenantId,
        name: 'Acme',
        slug: 'acme',
        settings: { allowSelfApproval: false },
      }),
    ),
  };
  const roles = {
    findOne: vi.fn(() =>
      query({ _id: roleId, name: 'Editor', permissions: ['content.create'] }),
    ),
  };
  const service = new AuthService(
    jwt,
    users as unknown as Model<User>,
    tenants as unknown as Model<Tenant>,
    roles as unknown as Model<Role>,
  );
  return { service, users };
}

describe('AuthService.login', () => {
  it('returns a JWT carrying sub, tenantId and isSuperAdmin', async () => {
    const { service } = await setup('editor');
    const result = await service.login('Editor@Acme.test', 'Password@123');

    const claims = jwt.verify<JwtPayload>(result.accessToken);
    expect(claims).toMatchObject({
      sub: result.user.id,
      tenantId: tenantId.toString(),
      isSuperAdmin: false,
    });
    expect(result.user).toMatchObject({
      email: 'editor@acme.test',
      role: { name: 'Editor' },
      permissions: ['content.create'],
    });
    expect(result.user).not.toHaveProperty('passwordHash');
  });

  it('rejects a wrong password', async () => {
    const { service } = await setup('editor');
    await expect(
      service.login('editor@acme.test', 'nope'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an unknown email after still running a bcrypt comparison', async () => {
    const { service } = await setup('none');
    const compare = vi.spyOn(bcrypt, 'compare');

    await expect(
      service.login('ghost@acme.test', 'Password@123'),
    ).rejects.toThrow(new UnauthorizedException('Invalid email or password'));
    expect(compare).toHaveBeenCalledOnce();
    compare.mockRestore();
  });
});
