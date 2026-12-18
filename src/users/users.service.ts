import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import { containsRegex, rethrowDuplicate } from '../common/http.js';
import { hashPassword } from '../common/password.js';
import type { JwtPayload } from '../common/request-context.js';
import { Role } from '../roles/schemas/role.schema.js';
import type {
  CreateUserDto,
  ListUsersQueryDto,
  UpdateUserDto,
} from './dto/user.dto.js';
import { User } from './schemas/user.schema.js';

const EMAIL_TAKEN = 'Email is already in use';

interface UserRow {
  _id: Types.ObjectId;
  email: string;
  name: string;
  tenantId: Types.ObjectId | null;
  roleId: { _id: Types.ObjectId; name: string } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface UserView {
  id: string;
  email: string;
  name: string;
  tenantId: string;
  role: { id: string; name: string } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

function toView(user: UserRow): UserView {
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name,
    tenantId: user.tenantId!.toString(),
    role: user.roleId && {
      id: user.roleId._id.toString(),
      name: user.roleId.name,
    },
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * Members of one tenant. Every query is filtered by the tenant from the
 * request context, so an id from another tenant is simply not found (404).
 * Super Admins have no tenant and never appear here.
 */
@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Role.name) private readonly roles: Model<Role>,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: ListUsersQueryDto) {
    const { page, limit, search, roleId } = query;
    const filter: QueryFilter<User> = { tenantId };
    if (roleId) filter.roleId = roleId;
    if (search) {
      filter.$or = [
        { name: containsRegex(search) },
        { email: containsRegex(search) },
      ];
    }

    const [rows, total] = await Promise.all([
      this.withRole(tenantId, this.users.find(filter))
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<UserRow[]>(),
      this.users.countDocuments(filter),
    ]);
    return { items: rows.map(toView), total, page, limit };
  }

  async get(tenantId: string, id: string): Promise<UserView> {
    const row = await this.withRole(
      tenantId,
      this.users.findOne({ _id: id, tenantId }),
    ).lean<UserRow>();
    if (!row) throw new NotFoundException('User not found');
    return toView(row);
  }

  async create(tenantId: string, dto: CreateUserDto): Promise<UserView> {
    await this.assertRoleInTenant(tenantId, dto.roleId);
    const user = await this.users
      .create({
        email: dto.email,
        name: dto.name,
        passwordHash: await hashPassword(dto.password),
        isSuperAdmin: false,
        tenantId,
        roleId: dto.roleId,
      })
      .catch((e: unknown) => rethrowDuplicate(e, EMAIL_TAKEN));
    return this.get(tenantId, user._id.toString());
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateUserDto,
    caller: JwtPayload,
  ): Promise<UserView> {
    const user = await this.users.findOne({ _id: id, tenantId });
    if (!user) throw new NotFoundException('User not found');

    let roleChange: { fromRoleId: string | null; toRoleId: string } | null =
      null;
    if (dto.roleId !== undefined && dto.roleId !== user.roleId?.toString()) {
      if (id === caller.sub) {
        throw new BadRequestException('You cannot change your own role');
      }
      await this.assertRoleInTenant(tenantId, dto.roleId);
      roleChange = {
        fromRoleId: user.roleId?.toString() ?? null,
        toRoleId: dto.roleId,
      };
      user.roleId = new Types.ObjectId(dto.roleId);
    }
    if (dto.email !== undefined) user.email = dto.email;
    if (dto.name !== undefined) user.name = dto.name;
    if (dto.password !== undefined) {
      user.passwordHash = await hashPassword(dto.password);
    }

    // save() rather than an update query, so document validators run.
    await user.save().catch((e: unknown) => rethrowDuplicate(e, EMAIL_TAKEN));
    if (roleChange) {
      await this.audit.record({
        tenantId,
        actorId: caller.sub,
        action: 'user.role_changed',
        targetType: 'user',
        targetId: user._id,
        metadata: roleChange,
      });
    }
    return this.get(tenantId, id);
  }

  async remove(tenantId: string, id: string, caller: JwtPayload) {
    if (id === caller.sub) {
      throw new BadRequestException('You cannot delete your own account');
    }
    const { deletedCount } = await this.users.deleteOne({ _id: id, tenantId });
    if (deletedCount === 0) throw new NotFoundException('User not found');
  }

  /** A role id from the request body must name a role of this tenant. */
  private async assertRoleInTenant(tenantId: string, roleId: string) {
    if (!(await this.roles.exists({ _id: roleId, tenantId }))) {
      throw new NotFoundException('Role not found');
    }
  }

  /** Adds the role's name; `match` keeps the lookup inside the tenant. */
  private withRole<Q extends { populate: (...args: any[]) => any }>(
    tenantId: string,
    query: Q,
  ): Q {
    return query.populate({
      path: 'roleId',
      select: 'name',
      match: { tenantId },
    }) as Q;
  }
}
