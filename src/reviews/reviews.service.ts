import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter, type UpdateQuery } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import type { AuditAction } from '../audit/schemas/audit-log.schema.js';
import { containsRegex } from '../common/http.js';
import {
  ContentVersion,
  type ReviewEventAction,
  type ReviewStatus,
} from '../content/schemas/content-version.schema.js';
import {
  Content,
  NOT_DELETED,
  type ContentStatus,
} from '../content/schemas/content.schema.js';
import { Tenant } from '../tenants/schemas/tenant.schema.js';
import type { ReviewQueueQueryDto } from './dto/review.dto.js';

type VersionRecord = ContentVersion & { _id: Types.ObjectId };

const NOT_CURRENT =
  'A newer version of this content exists; review the current version instead';

/**
 * The approval workflow on content versions:
 *
 *   draft --submit--> in_review --approve--> approved
 *                         |                     |
 *                         +--reject--> rejected  +--revoke--> in_review
 *
 * Every transition is one findOneAndUpdate whose filter names the state it
 * expects, so of two concurrent decisions exactly one applies and the other
 * gets 409. Rejected is final for a version: the editor edits (making a new
 * version) and submits that.
 *
 * The item's `status` mirrors its current version's review state, so lists
 * and the queue can filter on it.
 */
@Injectable()
export class ReviewsService {
  constructor(
    @InjectModel(Content.name) private readonly contents: Model<Content>,
    @InjectModel(ContentVersion.name)
    private readonly versions: Model<ContentVersion>,
    @InjectModel(Tenant.name) private readonly tenants: Model<Tenant>,
    private readonly audit: AuditService,
  ) {}

  /** Puts the current version of an item up for review. */
  async submit(
    tenantId: string,
    contentId: string,
    versionId: string,
    actorId: string,
  ) {
    const content = await this.findContent(tenantId, contentId);
    if (!content.currentVersionId.equals(versionId)) {
      throw new ConflictException(
        'Only the current version can be submitted for review',
      );
    }

    const now = new Date();
    const version = await this.transition(
      tenantId,
      contentId,
      versionId,
      'draft',
      'submitted',
      actorId,
      null,
      now,
      {
        reviewStatus: 'in_review',
        submittedBy: actorId,
        submittedAt: now,
        reviewerId: null,
        decision: null,
        reason: null,
        decidedAt: null,
      },
    );
    await this.syncContentStatus(tenantId, contentId, versionId, 'in_review');
    await this.recordReview(
      'review.submitted',
      tenantId,
      contentId,
      version,
      actorId,
    );
    return version;
  }

  /**
   * Approves a version under review. The submitter and the author cannot
   * approve it unless the tenant allows self-approval.
   */
  async approve(
    tenantId: string,
    contentId: string,
    versionId: string,
    actorId: string,
    comment: string | null,
  ) {
    const content = await this.findContent(tenantId, contentId);
    const version = await this.findVersion(tenantId, contentId, versionId);
    if (!content.currentVersionId.equals(version._id)) {
      throw new ConflictException(NOT_CURRENT);
    }
    await this.assertNotSelfApproval(tenantId, version, actorId);

    const now = new Date();
    const approved = await this.transition(
      tenantId,
      contentId,
      versionId,
      'in_review',
      'approved',
      actorId,
      comment,
      now,
      {
        reviewStatus: 'approved',
        reviewerId: actorId,
        decision: 'approved',
        reason: comment,
        decidedAt: now,
      },
      // The self-approval check above was made against this submitter.
      { submittedBy: version.submittedBy },
    );
    await this.syncContentStatus(tenantId, contentId, versionId, 'approved');
    await this.recordReview(
      'review.approved',
      tenantId,
      contentId,
      approved,
      actorId,
      {
        comment,
        selfApproval: isOwn(version, actorId),
      },
    );
    return approved;
  }

  /** Rejects a version under review. A reason is required. Rejection is final for the version. */
  async reject(
    tenantId: string,
    contentId: string,
    versionId: string,
    actorId: string,
    reason: string,
  ) {
    await this.findContent(tenantId, contentId);
    const now = new Date();
    const rejected = await this.transition(
      tenantId,
      contentId,
      versionId,
      'in_review',
      'rejected',
      actorId,
      reason,
      now,
      {
        reviewStatus: 'rejected',
        reviewerId: actorId,
        decision: 'rejected',
        reason,
        decidedAt: now,
      },
    );
    await this.syncContentStatus(tenantId, contentId, versionId, 'rejected');
    await this.recordReview(
      'review.rejected',
      tenantId,
      contentId,
      rejected,
      actorId,
      {
        reason,
      },
    );
    return rejected;
  }

  /**
   * Withdraws an approval and sends the version back to review. Refused for
   * the live version: unpublish it first. A scheduled publication of this
   * version must then be skipped, as it is no longer approved.
   */
  async revoke(
    tenantId: string,
    contentId: string,
    versionId: string,
    actorId: string,
    reason: string,
  ) {
    const content = await this.findContent(tenantId, contentId);
    if (content.publishedVersionId?.equals(versionId)) {
      throw new ConflictException(
        'This version is published; unpublish it before revoking its approval',
      );
    }

    const now = new Date();
    const revoked = await this.transition(
      tenantId,
      contentId,
      versionId,
      'approved',
      'revoked',
      actorId,
      reason,
      now,
      {
        reviewStatus: 'in_review',
        reviewerId: actorId,
        decision: 'revoked',
        reason,
        decidedAt: now,
      },
      // Not while it is live or being published: publish() marks the
      // version in a conditional update requiring `approved`, so exactly
      // one of a concurrent publish and revoke succeeds.
      { publishedAt: null },
    );
    await this.syncContentStatus(tenantId, contentId, versionId, 'in_review');
    await this.recordReview(
      'review.approval_revoked',
      tenantId,
      contentId,
      revoked,
      actorId,
      {
        reason,
      },
    );
    return revoked;
  }

  /**
   * Items whose current version awaits review, oldest submission first, with
   * that version's submitter and author. `isOwnSubmission` tells the UI when
   * the caller would be blocked by the self-approval rule.
   */
  async queue(tenantId: string, query: ReviewQueueQueryDto, actorId: string) {
    const { page, limit, locale, contentType, search } = query;
    const filter: QueryFilter<Content> = {
      tenantId,
      ...NOT_DELETED,
      status: 'in_review',
    };
    if (locale) filter.locale = locale;
    if (contentType) filter.contentType = contentType;
    if (search) {
      filter.$or = [
        { title: containsRegex(search) },
        { slug: containsRegex(search) },
      ];
    }

    const [items, total] = await Promise.all([
      this.contents
        .find(filter)
        .select('-body')
        .sort({ updatedAt: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.contents.countDocuments(filter),
    ]);

    const versions = await this.versions
      .find({
        tenantId,
        _id: { $in: items.map((c) => c.currentVersionId) },
        reviewStatus: 'in_review',
      })
      .select(
        'versionNumber authorId submittedBy submittedAt decision reason decidedAt',
      )
      .populate({ path: 'submittedBy', select: 'name email' })
      .populate({ path: 'authorId', select: 'name email' })
      .lean();
    const byId = new Map(versions.map((v) => [v._id.toString(), v]));

    return {
      items: items.flatMap((content) => {
        const version = byId.get(content.currentVersionId.toString());
        if (!version) return []; // moved on since the item was read
        const submitter = idOf(version.submittedBy);
        const author = idOf(version.authorId);
        return [
          {
            content,
            version,
            isOwnSubmission: submitter === actorId || author === actorId,
          },
        ];
      }),
      total,
      page,
      limit,
    };
  }

  private recordReview(
    action: AuditAction,
    tenantId: string,
    contentId: string,
    version: VersionRecord,
    actorId: string,
    extra: Record<string, unknown> = {},
  ) {
    return this.audit.record({
      tenantId,
      actorId,
      action,
      targetType: 'content_version',
      targetId: version._id,
      metadata: { contentId, versionNumber: version.versionNumber, ...extra },
    });
  }

  private async findContent(tenantId: string, contentId: string) {
    const content = await this.contents
      .findOne({ _id: contentId, tenantId, ...NOT_DELETED })
      .select('currentVersionId publishedVersionId')
      .lean();
    if (!content) throw new NotFoundException('Content not found');
    return content;
  }

  private async findVersion(
    tenantId: string,
    contentId: string,
    versionId: string,
  ): Promise<VersionRecord> {
    const version = await this.versions
      .findOne({ _id: versionId, contentId, tenantId })
      .lean();
    if (!version) throw new NotFoundException('Version not found');
    return version;
  }

  private async assertNotSelfApproval(
    tenantId: string,
    version: VersionRecord,
    actorId: string,
  ) {
    if (!isOwn(version, actorId)) return;

    const tenant = await this.tenants
      .findById(tenantId)
      .select('settings')
      .lean();
    if (tenant?.settings?.allowSelfApproval) return;
    throw new ForbiddenException(
      'You cannot approve a version you wrote or submitted; this tenant does not allow self-approval',
    );
  }

  /**
   * Moves a version from `from` to a new state in one conditional update,
   * appending to its review history. If the version is not in `from`, nothing
   * is written and the caller gets 409 naming the state it is actually in.
   */
  private async transition(
    tenantId: string,
    contentId: string,
    versionId: string,
    from: ReviewStatus,
    action: ReviewEventAction,
    actorId: string,
    reason: string | null,
    at: Date,
    $set: UpdateQuery<ContentVersion>['$set'],
    extraFilter: QueryFilter<ContentVersion> = {},
  ) {
    const updated = await this.versions
      .findOneAndUpdate(
        {
          _id: versionId,
          contentId,
          tenantId,
          reviewStatus: from,
          ...extraFilter,
        },
        {
          $set,
          $push: { reviewHistory: { action, actorId, reason, at } },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean();
    if (updated) return updated;

    const actual = await this.versions
      .findOne({ _id: versionId, contentId, tenantId })
      .select('reviewStatus publishedAt')
      .lean();
    if (!actual) throw new NotFoundException('Version not found');
    if (actual.reviewStatus === from) {
      // The state matched; one of the extra conditions did not.
      throw new ConflictException(
        actual.publishedAt
          ? 'This version is published; unpublish it before revoking its approval'
          : 'The version changed while you were acting on it; reload and try again',
      );
    }
    throw new ConflictException(
      `Version is ${actual.reviewStatus.replace('_', ' ')}; it must be ${from.replace('_', ' ')} to be ${action}`,
    );
  }

  /** Mirrors a version's review state onto its item, if it is still the current version. */
  private async syncContentStatus(
    tenantId: string,
    contentId: string,
    versionId: string,
    status: ContentStatus,
  ) {
    await this.contents.updateOne(
      {
        _id: contentId,
        tenantId,
        currentVersionId: versionId,
        ...NOT_DELETED,
      },
      { $set: { status } },
    );
  }
}

function idOf(ref: unknown): string | undefined {
  if (!ref) return undefined;
  if (ref instanceof Types.ObjectId) return ref.toString();
  return (ref as { _id?: Types.ObjectId })._id?.toString();
}

/** Whether the actor wrote or submitted the version (the self-approval rule). */
function isOwn(version: VersionRecord, actorId: string): boolean {
  return (
    version.submittedBy?.toString() === actorId ||
    version.authorId.toString() === actorId
  );
}
