import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { BCRYPT_ROUNDS } from '../common/password.js';
import { PERMISSIONS } from '../common/permissions.js';
import type { JwtPayload } from '../common/request-context.js';
import { Role } from '../roles/schemas/role.schema.js';
import { Tenant } from '../tenants/schemas/tenant.schema.js';
import { User } from '../users/schemas/user.schema.js';

// Compared against when the email is unknown, so a missing account takes as
// long to reject as a wrong password and response time does not reveal
// which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', BCRYPT_ROUNDS);

@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Tenant.name) private readonly tenants: Model<Tenant>,
    @InjectModel(Role.name) private readonly roles: Model<Role>,
  ) {}

  async login(email: string, password: string) {
    const user = await this.users
      .findOne({ email: email.toLowerCase() })
      .select('+passwordHash')
      .lean();

    const valid = await bcrypt.compare(
      password,
      user?.passwordHash ?? DUMMY_HASH,
    );
    if (!user || !valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const payload: JwtPayload = {
      sub: user._id.toString(),
      tenantId: user.tenantId?.toString() ?? null,
      isSuperAdmin: user.isSuperAdmin,
    };
    return {
      accessToken: await this.jwt.signAsync(payload),
      user: await this.me(payload.sub),
    };
  }

  /** The caller's profile, tenant and effective permissions, read fresh from the database. */
  async me(userId: string) {
    const user = await this.users.findById(userId).lean();
    if (!user) throw new UnauthorizedException('User no longer exists');

    const [tenant, role] = await Promise.all([
      user.tenantId
        ? this.tenants
            .findById(user.tenantId)
            .select('name slug settings')
            .lean()
        : null,
      user.roleId
        ? this.roles
            .findOne({ _id: user.roleId, tenantId: user.tenantId })
            .select('name permissions')
            .lean()
        : null,
    ]);

    return {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      isSuperAdmin: user.isSuperAdmin,
      tenant: tenant && {
        id: tenant._id.toString(),
        name: tenant.name,
        slug: tenant.slug,
        settings: tenant.settings,
      },
      role: role && { id: role._id.toString(), name: role.name },
      permissions: user.isSuperAdmin
        ? [...PERMISSIONS]
        : (role?.permissions ?? []),
    };
  }
}
