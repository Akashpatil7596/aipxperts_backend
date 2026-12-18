import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SCHEDULE_STATUSES = [
  'pending',
  'processing',
  'done',
  'cancelled',
  'skipped',
] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

/**
 * A request to publish one version of one item at `runAt`.
 *
 *   pending --worker claims--> processing --> done | skipped
 *      |
 *      +--cancel--> cancelled
 *
 * Every transition is a conditional update on the expected status, so a
 * cancel and a worker claim, or two workers, cannot both win.
 */
@Schema({ collection: 'publish_schedules', timestamps: true })
export class PublishSchedule {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true })
  tenantId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Content', required: true })
  contentId: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ContentVersion',
    required: true,
  })
  versionId: Types.ObjectId;

  @Prop({ type: Number, required: true })
  versionNumber: number;

  @Prop({ type: String, required: true })
  locale: string;

  @Prop({ type: Date, required: true })
  runAt: Date;

  @Prop({ type: String, enum: SCHEDULE_STATUSES, default: 'pending' })
  status: ScheduleStatus;

  /**
   * True while pending or processing. Backs the "one active schedule per
   * item" unique index (partial indexes cannot filter on `$in`).
   */
  @Prop({ type: Boolean, default: true })
  active: boolean;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  /** When a worker claimed it; lets a claim abandoned by a crash be retried. */
  @Prop({ type: Date, default: null })
  claimedAt: Date | null;

  @Prop({ type: Number, default: 0 })
  attempts: number;

  @Prop({ type: Date, default: null })
  processedAt: Date | null;

  /** Why it was skipped, or a note on how it finished. */
  @Prop({ type: String, default: null })
  outcome: string | null;

  @Prop({ type: String, default: null })
  lastError: string | null;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  cancelledBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  cancelledAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export type PublishScheduleDocument = HydratedDocument<PublishSchedule>;
export const PublishScheduleSchema =
  SchemaFactory.createForClass(PublishSchedule);

// One pending or processing schedule per item.
PublishScheduleSchema.index(
  { contentId: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
// The worker's claim query.
PublishScheduleSchema.index({ status: 1, runAt: 1 });
PublishScheduleSchema.index({ tenantId: 1, contentId: 1, createdAt: -1 });
