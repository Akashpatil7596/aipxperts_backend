import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { duplicateKeyError, query } from '../access/testing.js';
import type { ContentVersion } from '../content/schemas/content-version.schema.js';
import type { Content } from '../content/schemas/content.schema.js';
import { PublishingService } from './publishing.service.js';
import type { PublicationHistory } from './schemas/publication-history.schema.js';
import type { PublishSchedule } from './schemas/publish-schedule.schema.js';

const TENANT = new Types.ObjectId().toString();
const CONTENT = new Types.ObjectId().toString();
const V3 = new Types.ObjectId(); // the version being published
const V1 = new Types.ObjectId(); // what was live before
const ACTOR = new Types.ObjectId().toString();
const manual = { actorId: ACTOR, source: 'manual' as const };

interface Options {
  live?: Types.ObjectId | null;
  approved?: boolean;
  /** Whether the guarded switch on the item matches. */
  switchWins?: boolean;
  /** What a re-read after a lost switch finds live (undefined = item gone). */
  liveAfterRace?: Types.ObjectId | null | undefined;
}

function setup(options: Options = {}) {
  const {
    live = V1,
    approved = true,
    switchWins = true,
    liveAfterRace,
  } = options;
  const item = (publishedVersionId: Types.ObjectId | null) => ({
    _id: new Types.ObjectId(CONTENT),
    locale: 'en',
    currentVersionId: V3,
    publishedVersionId,
  });

  const contents = {
    findOne: vi.fn().mockImplementation(() => query(item(live))),
    findOneAndUpdate: vi.fn((_filter: unknown, _update: unknown) =>
      query(switchWins ? item(live) : null),
    ),
    updateOne: vi.fn((_filter: unknown, _update: unknown) =>
      Promise.resolve({ modifiedCount: 1 }),
    ),
  };
  if (!switchWins) {
    // Second findOne is the re-read after the lost switch.
    contents.findOne
      .mockImplementationOnce(() => query(item(live)))
      .mockImplementationOnce(() =>
        query(liveAfterRace === undefined ? null : item(liveAfterRace)),
      );
  }
  const versions = {
    findOneAndUpdate: vi.fn((_filter: unknown, _update: unknown) =>
      query(approved ? { _id: V3, versionNumber: 3 } : null),
    ),
    findOne: vi.fn(() =>
      query({
        _id: V3,
        versionNumber: 3,
        reviewStatus: approved ? 'approved' : 'in_review',
      }),
    ),
    updateOne: vi.fn((_filter: unknown, _update: unknown) =>
      Promise.resolve({ modifiedCount: 1 }),
    ),
  };
  const schedules = {
    create: vi.fn((doc: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => doc }),
    ),
    findOneAndUpdate: vi.fn((_filter: unknown, _update: unknown) =>
      query({ _id: 's1', versionId: V3, status: 'cancelled' }),
    ),
    findOne: vi.fn(() => query({ status: 'processing' })),
  };
  const history = {
    create: vi.fn((_doc: Record<string, unknown>) => Promise.resolve({})),
  };
  const audit = { record: vi.fn((_entry: AuditEntry) => Promise.resolve()) };
  const service = new PublishingService(
    contents as unknown as Model<Content>,
    versions as unknown as Model<ContentVersion>,
    schedules as unknown as Model<PublishSchedule>,
    history as unknown as Model<PublicationHistory>,
    audit as unknown as AuditService,
  );
  return { service, contents, versions, schedules, history, audit };
}

describe('PublishingService', () => {
  describe('publish', () => {
    it('claims the approved version, then switches only this item with the idempotency guard', async () => {
      const { service, versions, contents } = setup();
      const result = await service.publish(TENANT, CONTENT, V3, manual);

      expect(versions.findOneAndUpdate.mock.calls[0][0]).toEqual({
        _id: V3,
        contentId: CONTENT,
        tenantId: TENANT,
        reviewStatus: 'approved',
      });
      // One item (= one locale), not live yet, not deleted.
      expect(contents.findOneAndUpdate.mock.calls[0]).toEqual([
        {
          _id: CONTENT,
          tenantId: TENANT,
          deletedAt: null,
          publishedVersionId: { $ne: V3 },
        },
        { $set: { publishedVersionId: V3 } },
        { returnDocument: 'before' },
      ]);
      expect(result.alreadyPublished).toBe(false);
    });

    it('clears the replaced version, marks the item published and records history', async () => {
      const { service, versions, contents, history, audit } = setup();
      await service.publish(TENANT, CONTENT, V3, manual);

      expect(audit.record).toHaveBeenCalledWith({
        tenantId: TENANT,
        actorId: ACTOR,
        action: 'publish.published',
        targetType: 'content',
        targetId: CONTENT,
        metadata: {
          locale: 'en',
          versionId: V3,
          versionNumber: 3,
          previousVersionId: V1,
          via: 'manual',
          scheduleId: null,
        },
      });

      expect(versions.updateOne).toHaveBeenCalledWith(
        { _id: V1, tenantId: TENANT },
        { $set: { publishedAt: null } },
      );
      expect(contents.updateOne).toHaveBeenCalledWith(
        {
          _id: CONTENT,
          tenantId: TENANT,
          currentVersionId: V3,
          publishedVersionId: V3,
        },
        { $set: { status: 'published' } },
      );
      expect(history.create).toHaveBeenCalledWith({
        tenantId: TENANT,
        contentId: CONTENT,
        locale: 'en',
        versionId: V3,
        versionNumber: 3,
        previousVersionId: V1,
        action: 'published',
        actorId: ACTOR,
        source: 'manual',
        scheduleId: null,
      });
    });

    it('is a no-op for the version already live', async () => {
      const { service, versions, history, audit } = setup({ live: V3 });
      const result = await service.publish(TENANT, CONTENT, V3, manual);

      expect(result.alreadyPublished).toBe(true);
      expect(audit.record).not.toHaveBeenCalled();
      expect(versions.findOneAndUpdate).not.toHaveBeenCalled();
      expect(history.create).not.toHaveBeenCalled();
    });

    it('records one publication when a concurrent publish of the same version wins', async () => {
      const { service, versions, history } = setup({
        switchWins: false,
        liveAfterRace: V3,
      });
      const result = await service.publish(TENANT, CONTENT, V3, manual);

      expect(result.alreadyPublished).toBe(true);
      expect(history.create).not.toHaveBeenCalled();
      // The version is live, so its claim stays.
      expect(versions.updateOne).not.toHaveBeenCalled();
    });

    it('refuses a version that is not approved, changing nothing', async () => {
      const { service, contents, history } = setup({ approved: false });

      await expect(
        service.publish(TENANT, CONTENT, V3, manual),
      ).rejects.toThrow(
        new ConflictException(
          'Only approved versions can be published; this version is in review',
        ),
      );
      expect(contents.findOneAndUpdate).not.toHaveBeenCalled();
      expect(history.create).not.toHaveBeenCalled();
    });

    it('releases its claim if the item was deleted meanwhile', async () => {
      const { service, versions } = setup({
        switchWins: false,
        liveAfterRace: undefined,
      });

      await expect(
        service.publish(TENANT, CONTENT, V3, manual),
      ).rejects.toBeInstanceOf(NotFoundException);
      const [filter, update] = versions.updateOne.mock.calls[0];
      expect(filter).toMatchObject({ _id: V3, publishedAt: expect.any(Date) });
      expect(update).toEqual({ $set: { publishedAt: null } });
    });

    it('still succeeds when the history write fails', async () => {
      const { service, history } = setup();
      history.create.mockImplementationOnce(() =>
        Promise.reject(new Error('disk full')),
      );
      await expect(
        service.publish(TENANT, CONTENT, V3, manual),
      ).resolves.toMatchObject({ alreadyPublished: false });
    });
  });

  describe('unpublish', () => {
    it('takes the item offline and records it', async () => {
      const { service, contents, versions, history, audit } = setup({
        live: V3,
      });
      const result = await service.unpublish(TENANT, CONTENT, manual);

      expect(contents.findOneAndUpdate.mock.calls[0][0]).toEqual({
        _id: CONTENT,
        tenantId: TENANT,
        deletedAt: null,
        publishedVersionId: { $ne: null },
      });
      expect(versions.findOneAndUpdate.mock.calls[0][1]).toEqual({
        $set: { publishedAt: null },
      });
      expect(contents.updateOne).toHaveBeenCalledWith(
        { _id: CONTENT, tenantId: TENANT, status: 'published' },
        { $set: { status: 'approved' } },
      );
      expect(history.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'unpublished', versionId: V3 }),
      );
      expect(result.alreadyUnpublished).toBe(false);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'publish.unpublished',
          targetId: CONTENT,
        }),
      );
    });

    it('is a no-op when nothing is live', async () => {
      const { service, history } = setup({ live: null, switchWins: false });
      const result = await service.unpublish(TENANT, CONTENT, manual);
      expect(result.alreadyUnpublished).toBe(true);
      expect(history.create).not.toHaveBeenCalled();
    });
  });

  describe('schedule', () => {
    const future = () => new Date(Date.now() + 3_600_000);

    it('creates a pending schedule and marks the current item scheduled', async () => {
      const { service, schedules, contents, audit } = setup();
      const runAt = future();
      await service.schedule(TENANT, CONTENT, V3.toString(), runAt, ACTOR);

      expect(schedules.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT,
          contentId: CONTENT,
          versionId: V3.toString(),
          versionNumber: 3,
          locale: 'en',
          runAt,
          status: 'pending',
          active: true,
          createdBy: ACTOR,
        }),
      );
      expect(contents.updateOne).toHaveBeenCalledWith(
        {
          _id: CONTENT,
          tenantId: TENANT,
          currentVersionId: V3.toString(),
          deletedAt: null,
        },
        { $set: { status: 'scheduled' } },
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          action: 'publish.scheduled',
          targetType: 'publish_schedule',
        }),
      );
    });

    it('refuses a time in the past', async () => {
      const { service } = setup();
      await expect(
        service.schedule(
          TENANT,
          CONTENT,
          V3.toString(),
          new Date(Date.now() - 1000),
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a version that is not approved', async () => {
      const { service, schedules } = setup({ approved: false });
      await expect(
        service.schedule(TENANT, CONTENT, V3.toString(), future(), ACTOR),
      ).rejects.toThrow(/Only approved versions can be scheduled/);
      expect(schedules.create).not.toHaveBeenCalled();
    });

    it('refuses the version already live', async () => {
      const { service } = setup({ live: V3 });
      await expect(
        service.schedule(TENANT, CONTENT, V3.toString(), future(), ACTOR),
      ).rejects.toThrow(/already published/);
    });

    it('allows one active schedule per item', async () => {
      const { service, schedules } = setup();
      schedules.create.mockImplementationOnce(() =>
        Promise.reject(duplicateKeyError()),
      );
      await expect(
        service.schedule(TENANT, CONTENT, V3.toString(), future(), ACTOR),
      ).rejects.toThrow(/already has an active schedule/);
    });
  });

  describe('cancel', () => {
    it('cancels only a pending schedule, atomically', async () => {
      const { service, schedules, contents, audit } = setup();
      await service.cancel(TENANT, CONTENT, 's1', ACTOR);

      const [filter, update] = schedules.findOneAndUpdate.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(filter).toEqual({
        _id: 's1',
        contentId: CONTENT,
        tenantId: TENANT,
        status: 'pending',
      });
      expect(update.$set).toMatchObject({
        status: 'cancelled',
        active: false,
        cancelledBy: ACTOR,
      });
      expect(contents.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'scheduled', currentVersionId: V3 }),
        { $set: { status: 'approved' } },
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          action: 'publish.schedule_cancelled',
        }),
      );
    });

    it('answers 409 once a worker has claimed it', async () => {
      const { service, schedules } = setup();
      schedules.findOneAndUpdate.mockReturnValueOnce(query(null) as never);
      await expect(
        service.cancel(TENANT, CONTENT, 's1', ACTOR),
      ).rejects.toThrow(
        new ConflictException(
          'Schedule is processing; only pending schedules can be cancelled',
        ),
      );
    });
  });
});
