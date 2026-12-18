import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type QueryFilter } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import {
  containsRegex,
  type PaginationQueryDto,
  rethrowDuplicate,
} from '../common/http.js';
import type { JwtPayload } from '../common/request-context.js';
import { User } from '../users/schemas/user.schema.js';
import type { CreateRoleDto, UpdateRoleDto } from './dto/role.dto.js';
import { Role } from './schemas/role.schema.js';

const NAME_TAKEN = 'A role with this name already exists in the tenant';

/**
 * Tenant roles. Every query is filtered by the tenant from the request
 * context, so an id from another tenant is simply not found (404). Every
 * change that alters a role is audited.
 */
@Injectable()
export class RolesService {
  constructor(
    @InjectModel(Role.name) private readonly roles: Model<Role>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, { page, limit, search }: PaginationQueryDto) {
    const filter: QueryFilter<Role> = { tenantId };
    if (search) filter.name = containsRegex(search);

    const [items, total] = await Promise.all([
      this.roles
        .find(filter)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.roles.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  async get(tenantId: string, id: string) {
    const role = await this.roles.findOne({ _id: id, tenantId }).lean();
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  async create(tenantId: string, dto: CreateRoleDto, caller: JwtPayload) {
    const role = await this.roles
      .create({ tenantId, name: dto.name, permissions: dto.permissions })
      .catch((e: unknown) => rethrowDuplicate(e, NAME_TAKEN));
    await this.audit.record({
      tenantId,
      actorId: caller.sub,
      action: 'role.created',
      targetType: 'role',
      targetId: role._id,
      metadata: { name: role.name, permissions: role.permissions },
    });
    return role.toObject();
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateRoleDto,
    caller: JwtPayload,
  ) {
    if (dto.permissions && !dto.permissions.includes('users.manage')) {
      await this.assertNotOwnRole(tenantId, id, caller);
    }

    const $set: Partial<Role> = {};
    if (dto.name !== undefined) $set.name = dto.name;
    if (dto.permissions !== undefined) $set.permissions = dto.permissions;

    // The state before this update, read in the same atomic operation, so the
    // audit record shows exactly what this request changed.
    const before = await this.roles
      .findOneAndUpdate(
        { _id: id, tenantId },
        { $set },
        { returnDocument: 'before', runValidators: true },
      )
      .lean()
      .catch((e: unknown) => rethrowDuplicate(e, NAME_TAKEN));
    if (!before) throw new NotFoundException('Role not found');

    const metadata: Record<string, unknown> = {};
    if ($set.name !== undefined && $set.name !== before.name) {
      metadata.name = { from: before.name, to: $set.name };
    }
    if ($set.permissions) {
      const was = new Set(before.permissions);
      const now = new Set($set.permissions);
      const added = $set.permissions.filter((p) => !was.has(p));
      const removed = before.permissions.filter((p) => !now.has(p));
      if (added.length || removed.length) {
        metadata.permissionsAdded = added;
        metadata.permissionsRemoved = removed;
        metadata.permissions = $set.permissions;
      }
    }
    if (Object.keys(metadata).length > 0) {
      await this.audit.record({
        tenantId,
        actorId: caller.sub,
        action: 'role.updated',
        targetType: 'role',
        targetId: before._id,
        metadata,
      });
    }
    return this.get(tenantId, id);
  }

  /** Refused with 409 while any user still holds the role. */
  async remove(tenantId: string, id: string, caller: JwtPayload) {
    if (!(await this.roles.exists({ _id: id, tenantId }))) {
      throw new NotFoundException('Role not found');
    }
    if (await this.users.exists({ tenantId, roleId: id })) {
      throw new ConflictException(
        'Role is assigned to users; reassign them first',
      );
    }
    const deleted = await this.roles
      .findOneAndDelete({ _id: id, tenantId })
      .lean();
    if (!deleted) throw new NotFoundException('Role not found');
    await this.audit.record({
      tenantId,
      actorId: caller.sub,
      action: 'role.deleted',
      targetType: 'role',
      targetId: deleted._id,
      metadata: { name: deleted.name, permissions: deleted.permissions },
    });
  }

  /**
   * A tenant user may not strip users.manage from their own role: they would
   * lock themselves (and everyone sharing the role) out of this screen.
   */
  private async assertNotOwnRole(
    tenantId: string,
    roleId: string,
    caller: JwtPayload,
  ) {
    if (caller.isSuperAdmin) return;
    const self = await this.users
      .findOne({ _id: caller.sub, tenantId })
      .select('roleId')
      .lean();
    if (self?.roleId?.toString() === roleId) {
      throw new BadRequestException(
        'You cannot remove users.manage from your own role',
      );
    }
  }
}
