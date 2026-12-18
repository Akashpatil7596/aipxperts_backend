import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import {
  containsRegex,
  type PaginationQueryDto,
  rethrowDuplicate,
} from '../common/http.js';
import type {
  CreateContentDto,
  CreateTranslationDto,
  ListContentQueryDto,
  UpdateContentDto,
} from './dto/content.dto.js';
import { PublishSchedule } from '../publishing/schemas/publish-schedule.schema.js';
import { ContentVersion } from './schemas/content-version.schema.js';
import {
  Content,
  NOT_DELETED,
  SNAPSHOT_FIELDS,
} from './schemas/content.schema.js';

const SLUG_TAKEN = 'This slug is already used in this locale';
const LOCALE_TAKEN = 'This content already has a variant in that locale';
const CONCURRENT_EDIT =
  'The content was changed by someone else; reload it and try again';

type ContentRecord = Content & { _id: Types.ObjectId };

/** The versioned fields, as a plain object. */
interface Snapshot {
  title: string;
  slug: string;
  body: string;
  contentType: string;
  category: string | null;
}

/** Copies exactly the versioned fields out of an item, version or DTO. */
function snapshotOf(
  source: Omit<Snapshot, 'body' | 'category'> & {
    body?: string | null;
    category?: string | null;
  },
): Snapshot {
  return {
    title: source.title,
    slug: source.slug,
    body: source.body ?? '',
    contentType: source.contentType,
    category: source.category ?? null,
  };
}

function changedFields(a: Snapshot, b: Snapshot): string[] {
  return SNAPSHOT_FIELDS.filter((field) => a[field] !== b[field]);
}

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return changedFields(a, b).length === 0;
}

/** Maps a unique-index violation on contents to a 409 naming the clash. */
function rethrowContentConflict(error: unknown): never {
  const keys = Object.keys(
    (error as { keyPattern?: object } | null)?.keyPattern ?? {},
  );
  return rethrowDuplicate(
    error,
    keys.includes('translationGroupId') ? LOCALE_TAKEN : SLUG_TAKEN,
  );
}

/**
 * Content items and their version history. Every query is filtered by the
 * tenant from the request context, so another tenant's ids are not found,
 * and by NOT_DELETED, so soft-deleted items are not found either.
 *
 * Invariants:
 * - Each create, update or restore that changes a field appends one
 *   immutable version and makes it current. A no-op change appends nothing.
 * - Nothing here writes `publishedVersionId`: only publishing changes what
 *   is live, so editing a published item never alters the live version.
 */
@Injectable()
export class ContentService {
  constructor(
    @InjectModel(Content.name) private readonly contents: Model<Content>,
    @InjectModel(ContentVersion.name)
    private readonly versions: Model<ContentVersion>,
    @InjectModel(PublishSchedule.name)
    private readonly schedules: Model<PublishSchedule>,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: ListContentQueryDto) {
    const { page, limit, search, status, locale, contentType, category } =
      query;
    const filter: QueryFilter<Content> = { tenantId, ...NOT_DELETED };
    if (status) filter.status = status;
    if (locale) filter.locale = locale;
    if (contentType) filter.contentType = contentType;
    if (category) filter.category = category;
    if (search) {
      filter.$or = [
        { title: containsRegex(search) },
        { slug: containsRegex(search) },
      ];
    }

    const direction = query.sortOrder === 'asc' ? 1 : -1;
    const [items, total] = await Promise.all([
      this.contents
        .find(filter)
        .select('-body') // bodies can be large; fetch one item to read it
        .sort({ [query.sortBy]: direction, _id: direction })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.contents.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  async get(tenantId: string, id: string): Promise<ContentRecord> {
    const content = await this.contents
      .findOne({ _id: id, tenantId, ...NOT_DELETED })
      .lean();
    if (!content) throw new NotFoundException('Content not found');
    return content;
  }

  /**
   * Soft-deletes an item. Refused (409) while it is live or scheduled to go
   * live: unpublish it or cancel the schedule first. Versions are kept.
   *
   * The checks are part of the update's filter, so a publish or schedule that
   * lands at the same moment cannot slip past them.
   */
  async remove(tenantId: string, id: string, actorId: string) {
    // A schedule may target an approved version that is no longer current, in
    // which case the item's status is not `scheduled`; check the schedules.
    // (Should one be created right after this check, the worker skips it:
    // it never publishes a deleted item.)
    if (
      await this.schedules.exists({ tenantId, contentId: id, active: true })
    ) {
      throw new ConflictException(
        'Content is scheduled for publishing; cancel the schedule before deleting',
      );
    }
    const deleted = await this.contents
      .findOneAndUpdate(
        {
          _id: id,
          tenantId,
          ...NOT_DELETED,
          publishedVersionId: null,
          status: { $ne: 'scheduled' },
        },
        { $set: { deletedAt: new Date(), deletedBy: actorId } },
        { returnDocument: 'after' },
      )
      .lean();
    if (deleted) {
      await this.audit.record({
        tenantId,
        actorId,
        action: 'content.deleted',
        targetType: 'content',
        targetId: deleted._id,
        metadata: { locale: deleted.locale, slug: deleted.slug },
      });
      return;
    }

    // Nothing matched: say why.
    const content = await this.get(tenantId, id); // 404 if missing or deleted
    if (content.publishedVersionId) {
      throw new ConflictException(
        'Content is published; unpublish it before deleting',
      );
    }
    if (content.status === 'scheduled') {
      throw new ConflictException(
        'Content is scheduled for publishing; cancel the schedule before deleting',
      );
    }
    throw new ConflictException(CONCURRENT_EDIT);
  }

  async create(tenantId: string, dto: CreateContentDto, authorId: string) {
    const content = await this.insert(
      tenantId,
      dto.locale,
      snapshotOf(dto),
      authorId,
    );
    await this.audit.record({
      tenantId,
      actorId: authorId,
      action: 'content.created',
      targetType: 'content',
      targetId: content._id,
      metadata: {
        locale: content.locale,
        slug: content.slug,
        title: content.title,
        versionNumber: 1,
      },
    });
    return content;
  }

  /** Appends a version only when a field changes; otherwise returns the item unchanged. */
  async update(
    tenantId: string,
    id: string,
    dto: UpdateContentDto,
    authorId: string,
  ) {
    const content = await this.get(tenantId, id);
    const next = snapshotOf(content);
    for (const field of SNAPSHOT_FIELDS) {
      if (dto[field] !== undefined) (next[field] as unknown) = dto[field];
    }
    const updated = await this.commit(content, next, authorId, null);
    if (!updated) return content; // nothing changed: no version, no audit record

    await this.audit.record({
      tenantId,
      actorId: authorId,
      action: 'content.updated',
      targetType: 'content',
      targetId: content._id,
      metadata: {
        versionNumber: updated.currentVersionNumber,
        changedFields: changedFields(snapshotOf(content), next),
      },
    });
    return updated;
  }

  /** Appends a new version holding an older version's snapshot. History is never rewritten. */
  async restore(
    tenantId: string,
    id: string,
    versionId: string,
    authorId: string,
  ) {
    const content = await this.get(tenantId, id);
    const version = await this.versions
      .findOne({ _id: versionId, contentId: content._id, tenantId })
      .lean();
    if (!version) throw new NotFoundException('Version not found');

    const next = snapshotOf(version.snapshot);
    const restored = await this.commit(
      content,
      next,
      authorId,
      version.versionNumber,
    );
    if (!restored) {
      throw new BadRequestException(
        `Version ${version.versionNumber} already matches the current content`,
      );
    }
    await this.audit.record({
      tenantId,
      actorId: authorId,
      action: 'content.restored',
      targetType: 'content',
      targetId: content._id,
      metadata: {
        versionNumber: restored.currentVersionNumber,
        restoredFromVersionNumber: version.versionNumber,
        restoredFromVersionId: version._id,
        changedFields: changedFields(snapshotOf(content), next),
      },
    });
    return restored;
  }

  async listVersions(
    tenantId: string,
    id: string,
    { page, limit }: PaginationQueryDto,
  ) {
    await this.assertExists(tenantId, id);
    const filter = { contentId: id, tenantId };
    const [items, total] = await Promise.all([
      this.versions
        .find(filter)
        .sort({ versionNumber: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({ path: 'authorId', select: 'name email' })
        .lean(),
      this.versions.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  async getVersion(tenantId: string, id: string, versionId: string) {
    await this.assertExists(tenantId, id);
    const version = await this.versions
      .findOne({ _id: versionId, contentId: id, tenantId })
      .populate({ path: 'authorId', select: 'name email' })
      .lean();
    if (!version) throw new NotFoundException('Version not found');
    return version;
  }

  /** Creates a variant in another locale, in the same translation group, with its own history. */
  async createTranslation(
    tenantId: string,
    id: string,
    dto: CreateTranslationDto,
    authorId: string,
  ) {
    const source = await this.get(tenantId, id);
    const variant = await this.insert(
      tenantId,
      dto.locale,
      snapshotOf({
        title: dto.title,
        slug: dto.slug,
        body: dto.body ?? source.body,
        contentType: dto.contentType ?? source.contentType,
        category: dto.category === undefined ? source.category : dto.category,
      }),
      authorId,
      source.translationGroupId,
    );
    await this.audit.record({
      tenantId,
      actorId: authorId,
      action: 'content.translation_created',
      targetType: 'content',
      targetId: variant._id,
      metadata: {
        sourceContentId: source._id,
        translationGroupId: source.translationGroupId,
        locale: variant.locale,
        slug: variant.slug,
        versionNumber: 1,
      },
    });
    return variant;
  }

  async listTranslations(tenantId: string, id: string) {
    const source = await this.get(tenantId, id);
    return this.contents
      .find({
        tenantId,
        translationGroupId: source.translationGroupId,
        ...NOT_DELETED,
      })
      .select('-body')
      .sort({ locale: 1 })
      .lean();
  }

  private async assertExists(tenantId: string, id: string) {
    if (!(await this.contents.exists({ _id: id, tenantId, ...NOT_DELETED }))) {
      throw new NotFoundException('Content not found');
    }
  }

  /** Inserts a new item with version 1. */
  private async insert(
    tenantId: string,
    locale: string,
    snapshot: Snapshot,
    authorId: string,
    translationGroupId?: Types.ObjectId,
  ) {
    const contentId = new Types.ObjectId();
    const versionId = new Types.ObjectId();

    // The item goes first so a slug or locale clash fails before any version exists.
    const content = await this.contents
      .create({
        _id: contentId,
        tenantId,
        translationGroupId: translationGroupId ?? contentId,
        locale,
        ...snapshot,
        createdBy: authorId,
        status: 'draft',
        currentVersionId: versionId,
        currentVersionNumber: 1,
        publishedVersionId: null,
      })
      .catch(rethrowContentConflict);

    try {
      await this.versions.create({
        _id: versionId,
        contentId,
        tenantId,
        versionNumber: 1,
        snapshot,
        authorId,
        reviewStatus: 'draft',
      });
    } catch (error) {
      await this.contents.deleteOne({ _id: contentId, tenantId });
      throw error;
    }
    return content.toObject();
  }

  /**
   * Makes `next` the current state of `content` through a new version.
   * Returns null, writing nothing, when `next` equals the current state.
   *
   * Concurrency: the version number comes from the highest existing one, and
   * (contentId, versionNumber) is unique, so two writers cannot both create
   * the same number. The item then moves only if it is still on the version
   * this write was based on; otherwise the caller gets 409, not a lost update.
   */
  private async commit(
    content: ContentRecord,
    next: Snapshot,
    authorId: string,
    restoredFromVersionNumber: number | null,
  ): Promise<ContentRecord | null> {
    if (sameSnapshot(snapshotOf(content), next)) return null;

    if (
      next.slug !== content.slug &&
      (await this.contents.exists({
        tenantId: content.tenantId,
        locale: content.locale,
        slug: next.slug,
        _id: { $ne: content._id },
        ...NOT_DELETED,
      }))
    ) {
      throw new ConflictException(SLUG_TAKEN);
    }

    const latest = await this.versions
      .findOne({ contentId: content._id })
      .sort({ versionNumber: -1 })
      .select('versionNumber')
      .lean();
    const versionNumber = (latest?.versionNumber ?? 0) + 1;

    const version = await this.versions
      .create({
        contentId: content._id,
        tenantId: content.tenantId,
        versionNumber,
        snapshot: next,
        authorId,
        reviewStatus: 'draft',
        restoredFromVersionNumber,
      })
      .catch((e: unknown) => rethrowDuplicate(e, CONCURRENT_EDIT));

    try {
      const updated = await this.contents
        .findOneAndUpdate(
          {
            _id: content._id,
            tenantId: content.tenantId,
            currentVersionId: content.currentVersionId,
            // An item deleted mid-edit is not brought back to life.
            ...NOT_DELETED,
          },
          {
            $set: {
              ...next,
              status: 'draft',
              currentVersionId: version._id,
              currentVersionNumber: versionNumber,
            },
          },
          { returnDocument: 'after', runValidators: true },
        )
        .lean();
      if (!updated) throw new ConflictException(CONCURRENT_EDIT);
      return updated;
    } catch (error) {
      // The version never became current and nobody has seen it; drop it so
      // history only holds real states. Through the driver, because the
      // model refuses deletes.
      await this.versions.collection.deleteOne({ _id: version._id });
      return rethrowContentConflict(error);
    }
  }
}
