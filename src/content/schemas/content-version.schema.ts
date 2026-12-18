import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { makeAppendOnly } from '../../common/append-only.js';

export const REVIEW_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'rejected',
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** The latest review decision on a version. `revoked` sends it back to review. */
export const REVIEW_DECISIONS = ['approved', 'rejected', 'revoked'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const REVIEW_EVENT_ACTIONS = [
  'submitted',
  'approved',
  'rejected',
  'revoked',
] as const;
export type ReviewEventAction = (typeof REVIEW_EVENT_ACTIONS)[number];

/** One step of a version's review, kept in order in `reviewHistory`. */
@Schema({ _id: false })
export class ReviewEvent {
  @Prop({ type: String, enum: REVIEW_EVENT_ACTIONS, required: true })
  action: ReviewEventAction;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  actorId: Types.ObjectId;

  @Prop({ type: String, default: null })
  reason: string | null;

  @Prop({ type: Date, required: true })
  at: Date;
}
export const ReviewEventSchema = SchemaFactory.createForClass(ReviewEvent);

@Schema({ _id: false })
export class ContentSnapshot {
  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String, required: true })
  slug: string;

  @Prop({ type: String, default: '' })
  body: string;

  @Prop({ type: String, required: true })
  contentType: string;

  @Prop({ type: String, default: null })
  category: string | null;
}
export const ContentSnapshotSchema =
  SchemaFactory.createForClass(ContentSnapshot);

/**
 * An immutable point in a content item's history. Only the review fields may
 * change after insert (see MUTABLE_PATHS); everything else, and deletion, is
 * refused by the append-only hooks.
 */
@Schema({
  collection: 'content_versions',
  timestamps: { createdAt: true, updatedAt: false },
})
export class ContentVersion {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Content', required: true })
  contentId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true })
  tenantId: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  versionNumber: number;

  @Prop({ type: ContentSnapshotSchema, required: true })
  snapshot: ContentSnapshot;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  authorId: Types.ObjectId;

  @Prop({ type: String, enum: REVIEW_STATUSES, default: 'draft' })
  reviewStatus: ReviewStatus;

  /** Set when this version was made by restoring an older one. */
  @Prop({ type: Number, default: null })
  restoredFromVersionNumber: number | null;

  // Review workflow. These, unlike the content fields above, change after
  // insert, and only through ReviewsService's conditional updates.

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  submittedBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  submittedAt: Date | null;

  /** Who made the latest decision. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  reviewerId: Types.ObjectId | null;

  @Prop({ type: String, enum: [...REVIEW_DECISIONS, null], default: null })
  decision: ReviewDecision | null;

  /** Required for rejections and revocations; an optional comment on approval. */
  @Prop({ type: String, default: null })
  reason: string | null;

  @Prop({ type: Date, default: null })
  decidedAt: Date | null;

  /** Every submission and decision, oldest first. Only ever appended to. */
  @Prop({ type: [ReviewEventSchema], default: [] })
  reviewHistory: ReviewEvent[];

  /**
   * Set while this version is (or is being made) the live one; cleared when
   * it is unpublished or replaced. Publishing sets it in a conditional update
   * that requires `approved`, and revoking requires it to be null, so a
   * revoke and a publish of the same version can never both succeed.
   */
  @Prop({ type: Date, default: null })
  publishedAt: Date | null;

  createdAt: Date;
}

export type ContentVersionDocument = HydratedDocument<ContentVersion>;
export const ContentVersionSchema =
  SchemaFactory.createForClass(ContentVersion);

ContentVersionSchema.index(
  { contentId: 1, versionNumber: 1 },
  { unique: true },
);
ContentVersionSchema.index({ tenantId: 1, reviewStatus: 1 });

/**
 * Paths the review workflow may change after a version is written. The
 * snapshot, number, author and owners stay immutable.
 */
export const MUTABLE_PATHS: ReadonlySet<string> = new Set([
  'reviewStatus',
  'submittedBy',
  'submittedAt',
  'reviewerId',
  'decision',
  'reason',
  'decidedAt',
  'reviewHistory',
  'publishedAt',
]);

makeAppendOnly(ContentVersionSchema, 'Content version', MUTABLE_PATHS);
