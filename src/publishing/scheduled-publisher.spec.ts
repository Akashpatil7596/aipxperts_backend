import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { query } from '../access/testing.js';
import type { ContentVersion } from '../content/schemas/content-version.schema.js';
import type { Content } from '../content/schemas/content.schema.js';
import type { PublishingService } from './publishing.service.js';
import {
  MAX_ATTEMPTS,
  ScheduledPublisher,
  STALE_CLAIM_MS,
} from './scheduled-publisher.js';
import type { PublishSchedule } from './schemas/publish-schedule.schema.js';

const claimedAt = new Date('2026-12-18T10:00:00Z');

function schedule(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    tenantId: new Types.ObjectId(),
    contentId: new Types.ObjectId(),
    versionId: new Types.ObjectId(),
    createdBy: new Types.ObjectId(),
    status: 'processing',
    claimedAt,
    attempts: 1,
    ...overrides,
  } as any;
}

function setup({
  contentExists = true,
  reviewStatus = 'approved',
}: { contentExists?: boolean; reviewStatus?: string | null } = {}) {
  const schedules = {
    findOneAndUpdate: vi.fn((..._args: unknown[]) => query(null)),
    updateOne: vi.fn((_filter: unknown, _update: unknown) =>
      Promise.resolve({ modifiedCount: 1 }),
    ),
  };
  const contents = {
    findOne: vi.fn(() => query(contentExists ? { _id: 'c' } : null)),
  };
  const versions = {
    findOne: vi.fn(() => query(reviewStatus ? { reviewStatus } : null)),
  };
  const publishing = {
    publish: vi.fn((..._args: unknown[]) =>
      Promise.resolve({ alreadyPublished: false }),
    ),
    clearScheduledStatus: vi.fn((..._args: unknown[]) => Promise.resolve()),
  };
  const audit = { record: vi.fn((_entry: AuditEntry) => Promise.resolve()) };
  const worker = new ScheduledPublisher(
    schedules as unknown as Model<PublishSchedule>,
    contents as unknown as Model<Content>,
    versions as unknown as Model<ContentVersion>,
    publishing as unknown as PublishingService,
    audit as unknown as AuditService,
  );
  return { worker, schedules, publishing, audit };
}

/** The update the worker made to finish or release the schedule. */
const lastUpdate = (schedules: ReturnType<typeof setup>['schedules']) =>
  schedules.updateOne.mock.calls.at(-1) as [
    Record<string, unknown>,
    { $set: Record<string, unknown> },
  ];

describe('ScheduledPublisher', () => {
  it('claims due schedules atomically, pending -> processing, oldest first', async () => {
    const { worker, schedules } = setup();
    const now = new Date('2026-12-18T12:00:00Z');
    await worker.claimNext(now);

    const [filter, update, options] = schedules.findOneAndUpdate.mock
      .calls[0] as [any, any, any];
    expect(filter.$or).toEqual([
      { status: 'pending', runAt: { $lte: now } },
      {
        status: 'processing',
        claimedAt: { $lte: new Date(now.getTime() - STALE_CLAIM_MS) },
      },
    ]);
    expect(update.$set.status).toBe('processing');
    expect(update.$inc).toEqual({ attempts: 1 });
    expect(options).toMatchObject({ sort: { runAt: 1 } });
  });

  it('handles every due schedule and stops when none are left', async () => {
    const { worker, schedules, publishing } = setup();
    schedules.findOneAndUpdate
      .mockReturnValueOnce(query(schedule()) as never)
      .mockReturnValueOnce(query(schedule()) as never);

    await expect(worker.runDue()).resolves.toBe(2);
    expect(publishing.publish).toHaveBeenCalledTimes(2);
  });

  it('publishes an eligible schedule as its creator and marks it done', async () => {
    const { worker, schedules, publishing } = setup();
    const s = schedule();
    await worker.handle(s);

    expect(publishing.publish).toHaveBeenCalledWith(
      s.tenantId,
      s.contentId,
      s.versionId,
      { actorId: s.createdBy, source: 'schedule', scheduleId: s._id },
    );
    const [filter, update] = lastUpdate(schedules);
    // Only if this worker's claim still holds.
    expect(filter).toEqual({ _id: s._id, status: 'processing', claimedAt });
    expect(update.$set).toMatchObject({
      status: 'done',
      active: false,
      outcome: 'Published',
    });
  });

  it('marks done with a note when the version was already live', async () => {
    const { worker, schedules, publishing } = setup();
    publishing.publish.mockResolvedValueOnce({ alreadyPublished: true });
    await worker.handle(schedule());
    expect(lastUpdate(schedules)[1].$set).toMatchObject({
      status: 'done',
      outcome: 'Version was already published',
    });
  });

  it.each([
    [
      { reviewStatus: 'in_review' },
      'Version is no longer approved (it is in review)',
    ],
    [
      { reviewStatus: 'rejected' },
      'Version is no longer approved (it is rejected)',
    ],
    [{ reviewStatus: null }, 'Version no longer exists'],
    [{ contentExists: false }, 'Content was deleted'],
  ])('skips without publishing when ineligible: %j', async (state, reason) => {
    const { worker, schedules, publishing, audit } = setup(state);
    const s = schedule();
    await worker.handle(s);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: s.tenantId,
        actorId: null,
        action: 'publish.schedule_skipped',
        targetType: 'publish_schedule',
        targetId: s._id,
        metadata: expect.objectContaining({
          scheduledBy: s.createdBy,
          reason,
        }),
      }),
    );

    expect(publishing.publish).not.toHaveBeenCalled();
    expect(lastUpdate(schedules)[1].$set).toMatchObject({
      status: 'skipped',
      active: false,
      outcome: reason,
    });
    expect(publishing.clearScheduledStatus).toHaveBeenCalledWith(
      s.tenantId,
      s.contentId,
      s.versionId,
    );
  });

  it('skips when approval is revoked between its check and the publish', async () => {
    const { worker, schedules, publishing } = setup();
    publishing.publish.mockRejectedValueOnce(
      new ConflictException(
        'Only approved versions can be published; this version is in review',
      ),
    );
    await worker.handle(schedule());
    expect(lastUpdate(schedules)[1].$set).toMatchObject({
      status: 'skipped',
      outcome:
        'Only approved versions can be published; this version is in review',
    });
  });

  it('records nothing when another worker reclaimed the schedule meanwhile', async () => {
    const { worker, schedules, publishing, audit } = setup({
      reviewStatus: 'rejected',
    });
    schedules.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    await worker.handle(schedule());

    expect(publishing.clearScheduledStatus).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('returns a schedule to pending after an unexpected error, to retry', async () => {
    const { worker, schedules, publishing } = setup();
    publishing.publish.mockRejectedValueOnce(new Error('connection reset'));
    const s = schedule({ attempts: 1 });
    await worker.handle(s);

    expect(lastUpdate(schedules)).toEqual([
      { _id: s._id, status: 'processing', claimedAt },
      { $set: { status: 'pending', lastError: 'connection reset' } },
    ]);
    expect(publishing.clearScheduledStatus).not.toHaveBeenCalled();
  });

  it('gives up after the last attempt', async () => {
    const { worker, schedules, publishing } = setup();
    publishing.publish.mockRejectedValueOnce(
      new InternalServerErrorException('boom'),
    );
    await worker.handle(schedule({ attempts: MAX_ATTEMPTS }));
    expect(lastUpdate(schedules)[1].$set).toMatchObject({
      status: 'skipped',
      outcome: `Failed after ${MAX_ATTEMPTS} attempts: boom`,
    });
  });

  it('does not overlap ticks on one instance', async () => {
    const { worker } = setup();
    let release!: () => void;
    const runDue = vi
      .spyOn(worker, 'runDue')
      .mockImplementation(
        () => new Promise<number>((resolve) => (release = () => resolve(0))),
      );

    const first = worker.tick();
    await worker.tick(); // returns at once: the first is still running
    expect(runDue).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});
