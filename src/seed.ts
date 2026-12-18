/**
 * Seeds one Super Admin and two tenants, each with Admin, Editor, Reviewer and
 * Publisher roles and one user per role. Every password is Password@123.
 *
 * Safe to re-run: records are matched by their unique keys and updated in
 * place, and passwords are reset to the seed password.
 *
 *   npm run seed
 */
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { hashPassword } from './common/password.js';
import { DatabaseModule } from './config/database.module.js';
import { ModelsModule } from './config/models.module.js';
import { DEFAULT_ROLES } from './roles/default-roles.js';
import { Role } from './roles/schemas/role.schema.js';
import { Tenant } from './tenants/schemas/tenant.schema.js';
import { User } from './users/schemas/user.schema.js';

const PASSWORD = 'Password@123';

const TENANTS = [
  { name: 'Acme Media', slug: 'acme' },
  { name: 'Globex News', slug: 'globex' },
];

@Module({ imports: [DatabaseModule, ModelsModule] })
class SeedModule {}

async function seed() {
  const logger = new Logger('Seed');
  const app = await NestFactory.createApplicationContext(SeedModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const tenants = app.get<Model<Tenant>>(getModelToken(Tenant.name));
    const roles = app.get<Model<Role>>(getModelToken(Role.name));
    const users = app.get<Model<User>>(getModelToken(User.name));

    // Build unique indexes before writing, so duplicates fail loudly.
    await Promise.all([
      tenants.syncIndexes(),
      roles.syncIndexes(),
      users.syncIndexes(),
    ]);

    const passwordHash = await hashPassword(PASSWORD);
    // Through save(), not an update query: the conditional `required` on
    // tenantId/roleId reads the document, which update validators don't have.
    const upsertUser = async (email: string, fields: Partial<User>) => {
      const user = (await users.findOne({ email })) ?? new users({ email });
      user.set({ ...fields, passwordHash });
      return user.save();
    };

    const credentials: { email: string; tenant: string; role: string }[] = [];

    await upsertUser('superadmin@cms.test', {
      name: 'Super Admin',
      isSuperAdmin: true,
      tenantId: null,
      roleId: null,
    });
    credentials.push({
      email: 'superadmin@cms.test',
      tenant: '(all)',
      role: 'Super Admin',
    });

    for (const t of TENANTS) {
      const tenant = await tenants.findOneAndUpdate(
        { slug: t.slug },
        {
          $set: { name: t.name },
          $setOnInsert: { settings: { allowSelfApproval: false } },
        },
        { upsert: true, new: true, runValidators: true },
      );

      for (const [roleName, permissions] of Object.entries(DEFAULT_ROLES)) {
        const role = await roles.findOneAndUpdate(
          { tenantId: tenant._id, name: roleName },
          { $set: { permissions } },
          { upsert: true, new: true, runValidators: true },
        );

        const email = `${roleName.toLowerCase()}@${t.slug}.test`;
        await upsertUser(email, {
          name: `${t.name} ${roleName}`,
          isSuperAdmin: false,
          tenantId: tenant._id as Types.ObjectId,
          roleId: role._id as Types.ObjectId,
        });
        credentials.push({ email, tenant: t.slug, role: roleName });
      }
    }

    logger.log(
      `Seeded ${credentials.length} users. Password for all: ${PASSWORD}`,
    );
    console.table(credentials);
  } finally {
    await app.close();
  }
}

await seed();
