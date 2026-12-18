import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import { type PaginationQueryDto, rethrowDuplicate } from '../common/http.js';
import { ContentVersion } from '../content/schemas/content-version.schema.js';
import { Content, NOT_DELETED } from '../content/schemas/content.schema.js';
import {
  PublicationHistory,
  type PublicationAction,
  type PublicationSource,
} from './schemas/publication-history.schema.js';
import type { ListSchedulesQueryDto } from './dto/publishing.dto.js';
import { PublishSchedule } from './schemas/publish-schedule.schema.js';

type Id = string | Types.ObjectId;

export interface PublishActor {
  actorId: Id;
  source: PublicationSource;
  scheduleId?: Id | null;
}

/**
 * What is live, per item. An item is one locale, and every write here is
 * filtered by that item's own id, so publishing or unpublishing one language
 * variant never touches another.
 */
@Injectable()
export class PublishingService {
  private readonly logger = new Logger(PublishingService.name);

  constructor(
    @InjectModel(Content.name) private readonly contents: Model<Content>,
    @InjectModel(ContentVersion.name)
    private readonly versions: Model<ContentVersion>,
    @InjectModel(PublishSchedule.name)
    private readonly schedules: Model<PublishSchedule>,
    @InjectModel(PublicationHistory.name)
    private readonly history: Model<PublicationHistory>,
    private readonly audit: AuditService,
  ) {}

  /**
   * Makes an approved version the live one. Idempotent: publishing the
   * version that is already live changes nothing, records nothing, and
   * returns `alreadyPublished: true`, however many requests or workers race.
   *
   * 1. Claim the version: one conditional update that requires `approved`
   *    and marks it `publishedAt`. A concurrent revoke requires
   *    `publishedAt: null`, so exactly one of the two succeeds.
   * 2. Switch the item: one conditional update guarded on
   *    `publishedVersionId != versionId`. Of two concurrent publishes of the
   *    same version, only one matches; the other is the idempotent repeat.
   */
  async publish(
    tenantId: Id,
    contentId: Id,
    versionId: Id,
    actor: PublishActor,
  ) {
    const content = await this.findContent(tenantId, contentId);
    if (content.publishedVersionId?.equals(versionId)) {
      return { content, alreadyPublished: true };
    }

    const claimedAt = new Date();
    const version = await this.versions
      .findOneAndUpdate(
        { _id: versionId, contentId, tenantId, reviewStatus: 'approved' },
        { $set: { publishedAt: claimedAt } },
        { returnDocument: 'after' },
      )
      .select('versionNumber')
      .lean();
    if (!version) {
      const actual = await this.versions
        .findOne({ _id: versionId, contentId, tenantId })
        .select('reviewStatus')
        .lean();
      if (!actual) throw new NotFoundException('Version not found');
      throw new ConflictException(
        `Only approved versions can be published; this version is ${actual.reviewStatus.replace('_', ' ')}`,
      );
    }

    const before = await this.contents
      .findOneAndUpdate(
        {
          _id: contentId,
          tenantId,
          ...NOT_DELETED,
          publishedVersionId: { $ne: version._id },
        },
        { $set: { publishedVersionId: version._id } },
        { returnDocument: 'before' },
      )
      .select('publishedVersionId locale')
      .lean();

    if (!before) {
      const now = await this.contents
        .findOne({ _id: contentId, tenantId, ...NOT_DELETED })
        .lean();
      if (now?.publishedVersionId?.equals(version._id)) {
        return { content: now, alreadyPublished: true }; // a concurrent publish won
      }
      // The item was deleted meanwhile; release the claim.
      await this.versions.updateOne(
        { _id: version._id, publishedAt: claimedAt },
        { $set: { publishedAt: null } },
      );
      throw new NotFoundException('Content not found');
    }

    // Housekeeping after the switch. Each step only narrows to this item.
    if (before.publishedVersionId) {
      await this.versions.updateOne(
        { _id: before.publishedVersionId, tenantId },
        { $set: { publishedAt: null } },
      );
    }
    await this.contents.updateOne(
      {
        _id: contentId,
        tenantId,
        currentVersionId: version._id,
        publishedVersionId: version._id,
      },
      { $set: { status: 'published' } },
    );
    await this.record('published', {
      tenantId,
      contentId,
      locale: before.locale,
      versionId: version._id,
      versionNumber: version.versionNumber,
      previousVersionId: before.publishedVersionId,
      actor,
    });

    return {
      content: await this.findContent(tenantId, contentId),
      alreadyPublished: false,
    };
  }

  /** Takes an item offline. Idempotent: an item with nothing live is left as it is. */
  async unpublish(tenantId: Id, contentId: Id, actor: PublishActor) {
    const before = await this.contents
      .findOneAndUpdate(
        {
          _id: contentId,
          tenantId,
          ...NOT_DELETED,
          publishedVersionId: { $ne: null },
        },
        { $set: { publishedVersionId: null } },
        { returnDocument: 'before' },
      )
      .select('publishedVersionId locale')
      .lean();
    if (!before) {
      return {
        content: await this.findContent(tenantId, contentId), // 404 if missing
        alreadyUnpublished: true,
      };
    }

    const versionId = before.publishedVersionId!;
    const version = await this.versions
      .findOneAndUpdate(
        { _id: versionId, tenantId },
        { $set: { publishedAt: null } },
        { returnDocument: 'after' },
      )
      .select('versionNumber')
      .lean();
    // The published version was approved, so that is the item's state again.
    await this.contents.updateOne(
      { _id: contentId, tenantId, status: 'published' },
      { $set: { status: 'approved' } },
    );
    await this.record('unpublished', {
      tenantId,
      contentId,
      locale: before.locale,
      versionId,
      versionNumber: version?.versionNumber ?? 0,
      previousVersionId: null,
      actor,
    });

    return {
      content: await this.findContent(tenantId, contentId),
      alreadyUnpublished: false,
    };
  }

  /**
   * Schedules an approved version to be published at `runAt`. An item has at
   * most one active schedule. Approval is checked again when it runs.
   */
  async schedule(
    tenantId: string,
    contentId: string,
    versionId: string,
    runAt: Date,
    actorId: string,
  ) {
    if (runAt.getTime() <= Date.now()) {
      throw new BadRequestException('runAt must be in the future');
    }
    const content = await this.findContent(tenantId, contentId);
    const version = await this.versions
      .findOne({ _id: versionId, contentId, tenantId })
      .select('reviewStatus versionNumber')
      .lean();
    if (!version) throw new NotFoundException('Version not found');
    if (version.reviewStatus !== 'approved') {
      throw new ConflictException(
        `Only approved versions can be scheduled; this version is ${version.reviewStatus.replace('_', ' ')}`,
      );
    }
    if (content.publishedVersionId?.equals(versionId)) {
      throw new ConflictException('This version is already published');
    }

    const schedule = await this.schedules
      .create({
        tenantId,
        contentId,
        versionId,
        versionNumber: version.versionNumber,
        locale: content.locale,
        runAt,
        status: 'pending',
        active: true,
        createdBy: actorId,
      })
      .catch((e: unknown) =>
        rethrowDuplicate(
          e,
          'This content already has an active schedule; cancel it first',
        ),
      );

    await this.contents.updateOne(
      { _id: contentId, tenantId, currentVersionId: versionId, ...NOT_DELETED },
      { $set: { status: 'scheduled' } },
    );
    await this.audit.record({
      tenantId,
      actorId,
      action: 'publish.scheduled',
      targetType: 'publish_schedule',
      targetId: schedule._id,
      metadata: {
        contentId,
        versionId,
        versionNumber: version.versionNumber,
        locale: content.locale,
        runAt,
      },
    });
    return schedule.toObject();
  }

  /** Cancels a pending schedule. One that a worker already claimed can no longer be cancelled. */
  async cancel(
    tenantId: string,
    contentId: string,
    scheduleId: string,
    actorId: string,
  ) {
    const cancelled = await this.schedules
      .findOneAndUpdate(
        { _id: scheduleId, contentId, tenantId, status: 'pending' },
        {
          $set: {
            status: 'cancelled',
            active: false,
            cancelledBy: actorId,
            cancelledAt: new Date(),
          },
        },
        { returnDocument: 'after' },
      )
      .lean();
    if (!cancelled) {
      const actual = await this.schedules
        .findOne({ _id: scheduleId, contentId, tenantId })
        .select('status')
        .lean();
      if (!actual) throw new NotFoundException('Schedule not found');
      throw new ConflictException(
        `Schedule is ${actual.status}; only pending schedules can be cancelled`,
      );
    }
    await this.clearScheduledStatus(tenantId, contentId, cancelled.versionId);
    await this.audit.record({
      tenantId,
      actorId,
      action: 'publish.schedule_cancelled',
      targetType: 'publish_schedule',
      targetId: cancelled._id,
      metadata: {
        contentId,
        versionId: cancelled.versionId,
        versionNumber: cancelled.versionNumber,
        runAt: cancelled.runAt,
      },
    });
    return cancelled;
  }

  async listSchedules(
    tenantId: string,
    contentId: string,
    { page, limit }: PaginationQueryDto,
  ) {
    await this.findContent(tenantId, contentId);
    const filter = { tenantId, contentId };
    const [items, total] = await Promise.all([
      this.schedules
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({ path: 'createdBy', select: 'name email' })
        .lean(),
      this.schedules.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  /** Every schedule in the tenant, for the schedules overview. */
  async listTenantSchedules(
    tenantId: string,
    { page, limit, when, status, locale }: ListSchedulesQueryDto,
  ) {
    const filter: Record<string, unknown> = { tenantId };
    if (when === 'upcoming') filter.active = true;
    if (when === 'past') filter.active = false;
    if (status) filter.status = status;
    if (locale) filter.locale = locale;
    const sort: Record<string, 1 | -1> =
      when === 'upcoming'
        ? { runAt: 1, _id: 1 }
        : when === 'past'
          ? { updatedAt: -1, _id: -1 }
          : { createdAt: -1, _id: -1 };
    const [items, total] = await Promise.all([
      this.schedules
        .find(filter)
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({
          path: 'contentId',
          select: 'title slug locale contentType status deletedAt',
        })
        .populate({ path: 'createdBy', select: 'name email' })
        .populate({ path: 'cancelledBy', select: 'name email' })
        .lean(),
      this.schedules.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  async listHistory(
    tenantId: string,
    contentId: string,
    { page, limit }: PaginationQueryDto,
  ) {
    await this.findContent(tenantId, contentId);
    const filter = { tenantId, contentId };
    const [items, total] = await Promise.all([
      this.history
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({ path: 'actorId', select: 'name email' })
        .lean(),
      this.history.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }

  /** After a schedule ends without publishing, the item is no longer `scheduled`. */
  async clearScheduledStatus(tenantId: Id, contentId: Id, versionId: Id) {
    await this.contents.updateOne(
      {
        _id: contentId,
        tenantId,
        currentVersionId: versionId,
        status: 'scheduled',
      },
      { $set: { status: 'approved' } },
    );
  }

  private async findContent(tenantId: Id, contentId: Id) {
    const content = await this.contents
      .findOne({ _id: contentId, tenantId, ...NOT_DELETED })
      .lean();
    if (!content) throw new NotFoundException('Content not found');
    return content;
  }

  /**
   * Appends to the publication history and the audit log. Runs after the switch it describes,
   * without a transaction (a standalone MongoDB has none): a failure here is
   * logged rather than thrown, because the publish itself stands.
   */
  private async record(
    action: PublicationAction,
    entry: {
      tenantId: Id;
      contentId: Id;
      locale: string;
      versionId: Id;
      versionNumber: number;
      previousVersionId: Id | null;
      actor: PublishActor;
    },
  ) {
    const { actor, ...rest } = entry;
    try {
      await this.history.create({
        ...rest,
        action,
        actorId: actor.actorId,
        source: actor.source,
        scheduleId: actor.scheduleId ?? null,
      });
    } catch (error) {
      this.logger.error(
        `Publication history not written: ${action} content ${String(entry.contentId)} version ${String(entry.versionId)}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    await this.audit.record({
      tenantId: entry.tenantId,
      actorId: actor.actorId,
      action:
        action === 'published' ? 'publish.published' : 'publish.unpublished',
      targetType: 'content',
      targetId: entry.contentId,
      metadata: {
        locale: entry.locale,
        versionId: entry.versionId,
        versionNumber: entry.versionNumber,
        previousVersionId: entry.previousVersionId,
        via: actor.source,
        scheduleId: actor.scheduleId ?? null,
      },
    });
  }
}
