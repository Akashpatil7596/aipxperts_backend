import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditLog, AuditLogSchema } from '../audit/schemas/audit-log.schema.js';
import {
  ContentVersion,
  ContentVersionSchema,
} from '../content/schemas/content-version.schema.js';
import { Content, ContentSchema } from '../content/schemas/content.schema.js';
import {
  PublicationHistory,
  PublicationHistorySchema,
} from '../publishing/schemas/publication-history.schema.js';
import {
  PublishSchedule,
  PublishScheduleSchema,
} from '../publishing/schemas/publish-schedule.schema.js';
import { Role, RoleSchema } from '../roles/schemas/role.schema.js';
import { Tenant, TenantSchema } from '../tenants/schemas/tenant.schema.js';
import { User, UserSchema } from '../users/schemas/user.schema.js';

/**
 * Registers the core models once. Tenants, users and roles reference each
 * other (deleting a tenant checks users, deleting a role checks users), so
 * feature modules import this instead of each other.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Tenant.name, schema: TenantSchema },
      { name: User.name, schema: UserSchema },
      { name: Role.name, schema: RoleSchema },
      { name: Content.name, schema: ContentSchema },
      { name: ContentVersion.name, schema: ContentVersionSchema },
      { name: PublishSchedule.name, schema: PublishScheduleSchema },
      { name: PublicationHistory.name, schema: PublicationHistorySchema },
      { name: AuditLog.name, schema: AuditLogSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class ModelsModule {}
