import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { makeAppendOnly } from '../../common/append-only.js';

export const AUDIT_ACTIONS = [
  'content.created',
  'content.translation_created',
  'content.updated',
  'content.restored',
  'content.deleted',
  'review.submitted',
  'review.approved',
  'review.rejected',
  'review.approval_revoked',
  'publish.scheduled',
  'publish.schedule_cancelled',
  'publish.schedule_skipped',
  'publish.published',
  'publish.unpublished',
  'role.created',
  'role.updated',
  'role.deleted',
  'user.role_changed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_TARGET_TYPES = [
  'content',
  'content_version',
  'publish_schedule',
  'role',
  'user',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/** One recorded action in a tenant. Append-only: never updated or deleted. */
@Schema({
  collection: 'audit_logs',
  timestamps: { createdAt: true, updatedAt: false },
})
export class AuditLog {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true })
  tenantId: Types.ObjectId;

  /** Who acted; null when the system did (e.g. the scheduler skipping a schedule). */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  actorId: Types.ObjectId | null;

  @Prop({ type: String, enum: AUDIT_ACTIONS, required: true })
  action: AuditAction;

  @Prop({ type: String, enum: AUDIT_TARGET_TYPES, required: true })
  targetType: AuditTargetType;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  targetId: Types.ObjectId;

  /** Action-specific detail: version numbers, changed fields, reasons. */
  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  metadata: Record<string, unknown>;

  createdAt: Date;
}

export type AuditLogDocument = HydratedDocument<AuditLog>;
export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);

AuditLogSchema.index({ tenantId: 1, createdAt: -1 });
AuditLogSchema.index({ tenantId: 1, targetId: 1, createdAt: -1 });

makeAppendOnly(AuditLogSchema, 'Audit log');
