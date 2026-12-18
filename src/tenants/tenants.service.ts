import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type QueryFilter } from 'mongoose';
import {
  containsRegex,
  type PaginationQueryDto,
  rethrowDuplicate,
} from '../common/http.js';
import { Content } from '../content/schemas/content.schema.js';
import { DEFAULT_ROLES } from '../roles/default-roles.js';
import { Role } from '../roles/schemas/role.schema.js';
import { User } from '../users/schemas/user.schema.js';
import type { CreateTenantDto, UpdateTenantDto } from './dto/tenant.dto.js';
import { Tenant } from './schemas/tenant.schema.js';

const SLUG_TAKEN = 'A tenant with this slug already exists';

/** Platform-level tenant management. Only reachable by Super Admins. */
@Injectable()
export class TenantsService {
  constructor(
    @InjectModel(Tenant.name) private readonly tenants: Model<Tenant>,
    @InjectModel(Role.name) private readonly roles: Model<Role>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Content.name) private readonly contents: Model<Content>,
  ) {}

  async list({ page, limit, search }: PaginationQueryDto) {
    const filter: QueryFilter<Tenant> = search
      ? {
          $or: [
            { name: containsRegex(search) },
            { slug: containsRegex(search) },
          ],
        }
      : {};
    const [items, total] = await Promise.all([
      this.tenants
        .find(filter)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.tenants.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  async get(id: string) {
    const tenant = await this.tenants.findById(id).lean();
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }

  /** Creates the tenant and its default Admin/Editor/Reviewer/Publisher roles. */
  async create(dto: CreateTenantDto) {
    const tenant = await this.tenants
      .create({
        name: dto.name,
        slug: dto.slug,
        settings: {
          allowSelfApproval: dto.settings?.allowSelfApproval ?? false,
        },
      })
      .catch((e: unknown) => rethrowDuplicate(e, SLUG_TAKEN));

    await this.roles.insertMany(
      Object.entries(DEFAULT_ROLES).map(([name, permissions]) => ({
        tenantId: tenant._id,
        name,
        permissions,
      })),
    );
    return tenant.toObject();
  }

  async update(id: string, dto: UpdateTenantDto) {
    const $set: Record<string, unknown> = {};
    if (dto.name !== undefined) $set.name = dto.name;
    if (dto.slug !== undefined) $set.slug = dto.slug;
    // Settings are merged key by key, so omitted settings keep their values.
    for (const [key, value] of Object.entries(dto.settings ?? {})) {
      if (value !== undefined) $set[`settings.${key}`] = value;
    }

    const tenant = await this.tenants
      .findByIdAndUpdate(
        id,
        { $set },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .catch((e: unknown) => rethrowDuplicate(e, SLUG_TAKEN));
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }

  /**
   * Deletes an empty tenant and its roles. A tenant that still has users or
   * content is refused with 409, so no record is left pointing at a tenant
   * that no longer exists.
   */
  async remove(id: string) {
    if (!(await this.tenants.exists({ _id: id }))) {
      throw new NotFoundException('Tenant not found');
    }
    if (await this.users.exists({ tenantId: id })) {
      throw new ConflictException('Tenant still has users; delete them first');
    }
    if (await this.contents.exists({ tenantId: id })) {
      throw new ConflictException('Tenant still has content; delete it first');
    }
    await this.tenants.deleteOne({ _id: id });
    await this.roles.deleteMany({ tenantId: id });
  }
}
