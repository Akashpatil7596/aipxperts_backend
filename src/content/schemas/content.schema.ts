import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const CONTENT_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'rejected',
  'scheduled',
  'published',
] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

/** The fields every version snapshots. Locale is fixed per item: a new language is a new item. */
export const SNAPSHOT_FIELDS = [
  'title',
  'slug',
  'body',
  'contentType',
  'category',
] as const;

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A language tag such as `en`, `pt` or `pt-BR`. */
export const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;

/**
 * One language variant of a content item. Its editable fields always equal
 * the snapshot of `currentVersionId`, the newest version.
 *
 * `status` is the workflow state of that current version. What is live is
 * `publishedVersionId`, which only publishing changes: editing a published
 * item makes a new draft and leaves the live version as it is.
 */
@Schema({ timestamps: true, collection: 'contents' })
export class Content {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Tenant', required: true })
  tenantId: Types.ObjectId;

  /** Shared by all language variants of the same item. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  translationGroupId: Types.ObjectId;

  @Prop({ type: String, required: true, match: LOCALE_PATTERN })
  locale: string;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({
    type: String,
    required: true,
    lowercase: true,
    trim: true,
    match: SLUG_PATTERN,
  })
  slug: string;

  @Prop({ type: String, default: '' })
  body: string;

  @Prop({ type: String, required: true, lowercase: true, trim: true })
  contentType: string;

  @Prop({ type: String, default: null, trim: true })
  category: string | null;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  @Prop({ type: String, enum: CONTENT_STATUSES, default: 'draft' })
  status: ContentStatus;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ContentVersion',
    required: true,
  })
  currentVersionId: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  currentVersionNumber: number;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ContentVersion',
    default: null,
  })
  publishedVersionId: Types.ObjectId | null;

  /**
   * Set when the item is soft-deleted. Deleted items are invisible to every
   * query and free their slug and locale; their versions are kept.
   */
  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  deletedBy: Types.ObjectId | null;

  createdAt: Date;
  updatedAt: Date;
}

export type ContentDocument = HydratedDocument<Content>;
export const ContentSchema = SchemaFactory.createForClass(Content);

/** Merge into every query: soft-deleted items do not exist for the API. */
export const NOT_DELETED = { deletedAt: null };

// Uniqueness applies to live items only, so a deleted item's slug and locale
// can be reused. `$type: 'null'` because partial indexes cannot match `null`
// by equality; deletedAt always exists (it defaults to null).
const LIVE_ONLY = { partialFilterExpression: { deletedAt: { $type: 'null' } } };

// A slug is unique per tenant and language.
ContentSchema.index(
  { tenantId: 1, locale: 1, slug: 1 },
  { unique: true, ...LIVE_ONLY },
);
// One variant per language in a translation group.
ContentSchema.index(
  { tenantId: 1, translationGroupId: 1, locale: 1 },
  { unique: true, ...LIVE_ONLY },
);
// The default list: a tenant's content by status, newest first.
ContentSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
