import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types, type Model } from 'mongoose';
import { query } from '../access/testing.js';
import type { ContentVersion } from '../content/schemas/content-version.schema.js';
import type { Content } from '../content/schemas/content.schema.js';
import type { Tenant } from '../tenants/schemas/tenant.schema.js';
import { ReasonDto } from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

const TENANT = new Types.ObjectId().toString();
const CONTENT = new Types.ObjectId().toString();
const VERSION = new Types.ObjectId();
const AUTHOR = new Types.ObjectId().toString();
const SUBMITTER = new Types.ObjectId().toString();
const REVIEWER = new Types.ObjectId().toString();

interface SetupOptions {
  contentFound?: boolean;
  isCurrent?: boolean;
  publishedVersionId?: Types.ObjectId | null;
  reviewStatus?: string;
  /** What the conditional update finds; false simulates a lost race. */
  transitionWins?: boolean;
  /** The state a re-read finds after a lost race. */
  actualStatus?: string;
  allowSelfApproval?: boolean;
}

function setup(options: SetupOptions = {}) {
  const {
    contentFound = true,
    isCurrent = true,
    publishedVersionId = null,
    reviewStatus = 'in_review',
    transitionWins = true,
    actualStatus = 'approved',
    allowSelfApproval = false,
  } = options;

  const content = {
    _id: new Types.ObjectId(CONTENT),
    currentVersionId: isCurrent ? VERSION : new Types.ObjectId(),
    publishedVersionId,
  };
  const version = {
    _id: VERSION,
    contentId: new Types.ObjectId(CONTENT),
    tenantId: new Types.ObjectId(TENANT),
    authorId: new Types.ObjectId(AUTHOR),
    submittedBy: new Types.ObjectId(SUBMITTER),
    reviewStatus,
  };

  const contents = {
    findOne: vi.fn(() => query(contentFound ? content : null)),
    updateOne: vi.fn((_filter: unknown, _update: unknown) =>
      Promise.resolve({ modifiedCount: 1 }),
    ),
    find: vi.fn(() => query([])),
    countDocuments: vi.fn(() => Promise.resolve(0)),
  };
  const versions = {
    findOne: vi
      .fn()
      // First read: the version itself (approve) or the re-read after a lost race.
      .mockImplementation(() =>
        query({ ...version, reviewStatus: actualStatus }),
      )
      .mockImplementationOnce(() => query(version)),
    findOneAndUpdate: vi.fn(
      (_f: unknown, update: { $set: Record<string, unknown> }) =>
        query(transitionWins ? { ...version, ...update.$set } : null),
    ),
    find: vi.fn(() => query([])),
  };
  const tenants = {
    findById: vi.fn(() => query({ settings: { allowSelfApproval } })),
  };
  const audit = { record: vi.fn((_entry: AuditEntry) => Promise.resolve()) };
  const service = new ReviewsService(
    contents as unknown as Model<Content>,
    versions as unknown as Model<ContentVersion>,
    tenants as unknown as Model<Tenant>,
    audit as unknown as AuditService,
  );
  return { service, contents, versions, tenants, audit };
}

const updateCall = (fn: { mock: { calls: unknown[][] } }) =>
  fn.mock.calls[0] as [Record<string, unknown>, Record<string, any>];

describe('ReviewsService', () => {
  describe('submit', () => {
    it('moves the current draft to in_review in one conditional update', async () => {
      const { service, versions, contents } = setup({ reviewStatus: 'draft' });
      await service.submit(TENANT, CONTENT, VERSION.toString(), SUBMITTER);

      const [filter, update] = updateCall(versions.findOneAndUpdate);
      expect(filter).toEqual({
        _id: VERSION.toString(),
        contentId: CONTENT,
        tenantId: TENANT,
        reviewStatus: 'draft',
      });
      expect(update.$set).toMatchObject({
        reviewStatus: 'in_review',
        submittedBy: SUBMITTER,
        decision: null,
      });
      expect(update.$push.reviewHistory).toMatchObject({
        action: 'submitted',
        actorId: SUBMITTER,
      });
      expect(contents.updateOne).toHaveBeenCalledWith(
        {
          _id: CONTENT,
          tenantId: TENANT,
          currentVersionId: VERSION.toString(),
          deletedAt: null,
        },
        { $set: { status: 'in_review' } },
      );
    });

    it('refuses a version that is not the current one', async () => {
      const { service, versions } = setup({ isCurrent: false });
      await expect(
        service.submit(TENANT, CONTENT, VERSION.toString(), SUBMITTER),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(versions.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('answers 409 naming the actual state when the version is not a draft', async () => {
      const { service, contents } = setup({
        transitionWins: false,
        actualStatus: 'in_review',
      });
      await expect(
        service.submit(TENANT, CONTENT, VERSION.toString(), SUBMITTER),
      ).rejects.toThrow(
        new ConflictException(
          'Version is in review; it must be draft to be submitted',
        ),
      );
      expect(contents.updateOne).not.toHaveBeenCalled();
    });

    it('returns 404 for content of another tenant', async () => {
      const { service } = setup({ contentFound: false });
      await expect(
        service.submit(TENANT, CONTENT, VERSION.toString(), SUBMITTER),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('approve', () => {
    it('records reviewer, decision, comment and time, conditioned on in_review', async () => {
      const { service, versions, contents, audit } = setup();
      await service.approve(
        TENANT,
        CONTENT,
        VERSION.toString(),
        REVIEWER,
        'Looks good',
      );

      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT,
          actorId: REVIEWER,
          action: 'review.approved',
          targetType: 'content_version',
          metadata: expect.objectContaining({
            contentId: CONTENT,
            comment: 'Looks good',
            selfApproval: false,
          }),
        }),
      );

      const [filter, update] = updateCall(versions.findOneAndUpdate);
      expect(filter).toMatchObject({
        reviewStatus: 'in_review',
        submittedBy: new Types.ObjectId(SUBMITTER),
      });
      expect(update.$set).toEqual({
        reviewStatus: 'approved',
        reviewerId: REVIEWER,
        decision: 'approved',
        reason: 'Looks good',
        decidedAt: expect.any(Date),
      });
      expect(contents.updateOne.mock.calls[0][1]).toEqual({
        $set: { status: 'approved' },
      });
    });

    it.each([
      ['the submitter', SUBMITTER],
      ['the author', AUTHOR],
    ])('blocks approval by %s by default', async (_who, actor) => {
      const { service, versions } = setup();
      await expect(
        service.approve(TENANT, CONTENT, VERSION.toString(), actor, null),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(versions.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('allows self-approval when the tenant enables it', async () => {
      const { service, tenants } = setup({ allowSelfApproval: true });
      await expect(
        service.approve(TENANT, CONTENT, VERSION.toString(), SUBMITTER, null),
      ).resolves.toMatchObject({ reviewStatus: 'approved' });
      expect(tenants.findById).toHaveBeenCalledWith(TENANT);
    });

    it('does not read tenant settings for an independent reviewer', async () => {
      const { service, tenants } = setup();
      await service.approve(
        TENANT,
        CONTENT,
        VERSION.toString(),
        REVIEWER,
        null,
      );
      expect(tenants.findById).not.toHaveBeenCalled();
    });

    it('refuses a superseded version', async () => {
      const { service, versions } = setup({ isCurrent: false });
      await expect(
        service.approve(TENANT, CONTENT, VERSION.toString(), REVIEWER, null),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(versions.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('lets only one of two concurrent decisions apply', async () => {
      const { service, contents, audit } = setup({
        transitionWins: false,
        actualStatus: 'rejected',
      });
      await expect(
        service.approve(TENANT, CONTENT, VERSION.toString(), REVIEWER, null),
      ).rejects.toThrow(/Version is rejected/);
      expect(contents.updateOne).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe('reject', () => {
    it('records the reason and is allowed for the submitter', async () => {
      const { service, versions, audit } = setup();
      await service.reject(
        TENANT,
        CONTENT,
        VERSION.toString(),
        SUBMITTER,
        'Wrong figures',
      );

      const [filter, update] = updateCall(versions.findOneAndUpdate);
      expect(filter).toMatchObject({ reviewStatus: 'in_review' });
      expect(update.$set).toMatchObject({
        reviewStatus: 'rejected',
        decision: 'rejected',
        reason: 'Wrong figures',
        reviewerId: SUBMITTER,
      });
      expect(update.$push.reviewHistory).toMatchObject({
        action: 'rejected',
        reason: 'Wrong figures',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: SUBMITTER,
          action: 'review.rejected',
          metadata: expect.objectContaining({ reason: 'Wrong figures' }),
        }),
      );
    });

    it.each([[{}], [{ reason: '' }], [{ reason: '   ' }], [{ reason: null }]])(
      'requires a non-blank reason: %j',
      async (body) => {
        const errors = await validate(plainToInstance(ReasonDto, body));
        expect(errors.map((e) => e.property)).toEqual(['reason']);
      },
    );
  });

  describe('revoke', () => {
    it('sends an approved version back to review', async () => {
      const { service, versions, contents } = setup();
      await service.revoke(
        TENANT,
        CONTENT,
        VERSION.toString(),
        REVIEWER,
        'Legal hold',
      );

      const [filter, update] = updateCall(versions.findOneAndUpdate);
      expect(filter).toMatchObject({ reviewStatus: 'approved' });
      expect(update.$set).toMatchObject({
        reviewStatus: 'in_review',
        decision: 'revoked',
        reason: 'Legal hold',
      });
      expect(contents.updateOne.mock.calls[0][1]).toEqual({
        $set: { status: 'in_review' },
      });
    });

    it('only revokes a version not being published, in the same conditional update', async () => {
      const { service, versions } = setup();
      await service.revoke(TENANT, CONTENT, VERSION.toString(), REVIEWER, 'x');
      expect(updateCall(versions.findOneAndUpdate)[0]).toMatchObject({
        reviewStatus: 'approved',
        publishedAt: null,
      });
    });

    it('explains a revoke that lost the race to a publish', async () => {
      const { service, versions } = setup({ transitionWins: false });
      versions.findOne.mockReset();
      versions.findOne.mockImplementation(() =>
        query({ reviewStatus: 'approved', publishedAt: new Date() }),
      );
      await expect(
        service.revoke(TENANT, CONTENT, VERSION.toString(), REVIEWER, 'x'),
      ).rejects.toThrow(/unpublish it before revoking/);
    });

    it('refuses to revoke the published version', async () => {
      const { service, versions } = setup({ publishedVersionId: VERSION });
      await expect(
        service.revoke(TENANT, CONTENT, VERSION.toString(), REVIEWER, 'x'),
      ).rejects.toThrow(/unpublish it before revoking/);
      expect(versions.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('answers 409 when the version is not approved', async () => {
      const { service } = setup({
        transitionWins: false,
        actualStatus: 'in_review',
      });
      await expect(
        service.revoke(TENANT, CONTENT, VERSION.toString(), REVIEWER, 'x'),
      ).rejects.toThrow(/must be approved/);
    });
  });

  describe('queue', () => {
    it('lists in-review items of the tenant, oldest first, flagging own submissions', async () => {
      const { service, contents, versions } = setup();
      const item = {
        _id: new Types.ObjectId(CONTENT),
        currentVersionId: VERSION,
      };
      const chain: Record<string, unknown> = {};
      const sort = vi.fn(() => chain);
      Object.assign(chain, {
        select: () => chain,
        sort,
        skip: () => chain,
        limit: () => chain,
        lean: () => Promise.resolve([item]),
      });
      contents.find.mockReturnValueOnce(chain as never);
      contents.countDocuments.mockResolvedValueOnce(1);
      versions.find.mockReturnValueOnce(
        query([
          {
            _id: VERSION,
            versionNumber: 2,
            submittedBy: { _id: new Types.ObjectId(SUBMITTER), name: 'S' },
            authorId: { _id: new Types.ObjectId(AUTHOR), name: 'A' },
          },
        ]) as never,
      );

      const result = await service.queue(
        TENANT,
        { page: 1, limit: 20, locale: 'en' },
        SUBMITTER,
      );

      expect(contents.find).toHaveBeenCalledWith({
        tenantId: TENANT,
        deletedAt: null,
        status: 'in_review',
        locale: 'en',
      });
      expect(sort).toHaveBeenCalledWith({ updatedAt: 1, _id: 1 });
      expect(versions.find).toHaveBeenCalledWith({
        tenantId: TENANT,
        _id: { $in: [VERSION] },
        reviewStatus: 'in_review',
      });
      expect(result.total).toBe(1);
      expect(result.items[0]).toMatchObject({
        isOwnSubmission: true,
        version: { versionNumber: 2 },
      });
    });
  });
});
