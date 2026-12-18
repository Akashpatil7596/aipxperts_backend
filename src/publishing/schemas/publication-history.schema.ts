import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { makeAppendOnly } from '../../common/append-only.js';

export const PUBLICATION_ACTIONS = ['published', 'unpublished'] as const;
export type PublicationAction = (typeof PUBLICATION_ACTIONS)[number];

export const PUBLICATION_SOURCES = ['manual', 'schedule'] as const;
export type PublicationSource = (typeof PUBLICATION_SOURCES)[number];

/**
 * One change to what is live for one item (one locale). Written only when
 * the live version actually changed, so an idempotent repeat leaves no
 * record. Append-only.
 */
@Schema({
  collection: 'publication_history',
  timestamps: { createdAt: true, updatedAt: false },
})
export class PublicationHistory {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true })
  tenantId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Content', required: true })
  contentId: Types.ObjectId;

  @Prop({ type: String, required: true })
  locale: string;

  @Prop({ type: String, enum: PUBLICATION_ACTIONS, required: true })
  action: PublicationAction;

  /** The version published, or the one taken down. */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ContentVersion',
    required: true,
  })
  versionId: Types.ObjectId;

  @Prop({ type: Number, required: true })
  versionNumber: number;

  /** What was live before a publish replaced it, if anything. */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ContentVersion',
    default: null,
  })
  previousVersionId: Types.ObjectId | null;

  /** The user who acted; for a scheduled publish, who scheduled it. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  actorId: Types.ObjectId;

  @Prop({ type: String, enum: PUBLICATION_SOURCES, required: true })
  source: PublicationSource;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'PublishSchedule',
    default: null,
  })
  scheduleId: Types.ObjectId | null;

  createdAt: Date;
}

export type PublicationHistoryDocument = HydratedDocument<PublicationHistory>;
export const PublicationHistorySchema =
  SchemaFactory.createForClass(PublicationHistory);

PublicationHistorySchema.index({ tenantId: 1, contentId: 1, createdAt: -1 });

makeAppendOnly(PublicationHistorySchema, 'Publication history');
