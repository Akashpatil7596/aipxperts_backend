import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { AuditService } from '../audit/audit.service.js';
import { ContentVersion } from '../content/schemas/content-version.schema.js';
import { Content, NOT_DELETED } from '../content/schemas/content.schema.js';
import { PublishingService } from './publishing.service.js';
import {
  PublishSchedule,
  type ScheduleStatus,
} from './schemas/publish-schedule.schema.js';

type ScheduleRecord = PublishSchedule & { _id: Types.ObjectId };

/** Most schedules handled per tick, so one tick cannot run unbounded. */
export const BATCH_SIZE = 50;
/** A claim older than this is presumed abandoned by a crashed worker and retried. */
export const STALE_CLAIM_MS = 5 * 60_000;
/** Unexpected errors are retried on later ticks up to this many attempts. */
export const MAX_ATTEMPTS = 5;

/**
 * Publishes due schedules every 30 seconds.
 *
 * Safe with several app instances: a schedule is claimed (pending ->
 * processing) by one conditional update, so only one worker gets it; and
 * publishing is idempotent, so even a retried claim cannot publish twice.
 */
@Injectable()
export class ScheduledPublisher {
  private readonly logger = new Logger(ScheduledPublisher.name);
  private running = false;

  constructor(
    @InjectModel(PublishSchedule.name)
    private readonly schedules: Model<PublishSchedule>,
    @InjectModel(Content.name) private readonly contents: Model<Content>,
    @InjectModel(ContentVersion.name)
    private readonly versions: Model<ContentVersion>,
    private readonly publishing: PublishingService,
    private readonly audit: AuditService,
  ) {}

  @Cron('*/30 * * * * *', { name: 'publish-due-schedules' })
  async tick(): Promise<void> {
    if (this.running) return; // the previous tick on this instance is still going
    this.running = true;
    try {
      const handled = await this.runDue();
      if (handled > 0) this.logger.log(`Handled ${handled} due schedule(s)`);
    } catch (error) {
      this.logger.error(
        'Scheduled publishing tick failed',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  /** Claims and handles due schedules, one at a time. Returns how many it handled. */
  async runDue(now = new Date()): Promise<number> {
    let handled = 0;
    while (handled < BATCH_SIZE) {
      const schedule = await this.claimNext(now);
      if (!schedule) break;
      await this.handle(schedule);
      handled++;
    }
    return handled;
  }

  /** pending (and due) -> processing, atomically. Also re-claims abandoned claims. */
  claimNext(now: Date): Promise<ScheduleRecord | null> {
    return this.schedules
      .findOneAndUpdate(
        {
          $or: [
            { status: 'pending', runAt: { $lte: now } },
            {
              status: 'processing',
              claimedAt: { $lte: new Date(now.getTime() - STALE_CLAIM_MS) },
            },
          ],
        },
        {
          $set: { status: 'processing', claimedAt: new Date() },
          $inc: { attempts: 1 },
        },
        { sort: { runAt: 1 }, returnDocument: 'after' },
      )
      .lean();
  }

  async handle(schedule: ScheduleRecord): Promise<void> {
    try {
      const reason = await this.ineligibility(schedule);
      if (reason) {
        await this.finish(schedule, 'skipped', reason);
        return;
      }
      const { alreadyPublished } = await this.publishing.publish(
        schedule.tenantId,
        schedule.contentId,
        schedule.versionId,
        {
          actorId: schedule.createdBy,
          source: 'schedule',
          scheduleId: schedule._id,
        },
      );
      await this.finish(
        schedule,
        'done',
        alreadyPublished ? 'Version was already published' : 'Published',
      );
    } catch (error) {
      await this.fail(schedule, error);
    }
  }

  /**
   * Why the schedule must not publish, or null if it may. Checked right
   * before publishing; publish() then re-checks approval atomically.
   */
  private async ineligibility(
    schedule: ScheduleRecord,
  ): Promise<string | null> {
    const content = await this.contents
      .findOne({
        _id: schedule.contentId,
        tenantId: schedule.tenantId,
        ...NOT_DELETED,
      })
      .select('_id')
      .lean();
    if (!content) return 'Content was deleted';

    const version = await this.versions
      .findOne({
        _id: schedule.versionId,
        contentId: schedule.contentId,
        tenantId: schedule.tenantId,
      })
      .select('reviewStatus')
      .lean();
    if (!version) return 'Version no longer exists';
    if (version.reviewStatus !== 'approved') {
      return `Version is no longer approved (it is ${version.reviewStatus.replace('_', ' ')})`;
    }
    return null;
  }

  /**
   * An eligibility failure found by publish() itself (404/409, e.g. a revoke
   * that landed after the check above) skips the schedule. Anything else is
   * retried on a later tick, up to MAX_ATTEMPTS.
   */
  private async fail(schedule: ScheduleRecord, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof HttpException ? error.getStatus() : 500;

    if (status === 404 || status === 409) {
      await this.finish(schedule, 'skipped', message);
      return;
    }
    if (schedule.attempts >= MAX_ATTEMPTS) {
      await this.finish(
        schedule,
        'skipped',
        `Failed after ${schedule.attempts} attempts: ${message}`,
      );
      return;
    }
    this.logger.warn(
      `Schedule ${schedule._id.toString()} failed (attempt ${schedule.attempts}); will retry: ${message}`,
    );
    await this.schedules.updateOne(
      {
        _id: schedule._id,
        status: 'processing',
        claimedAt: schedule.claimedAt,
      },
      { $set: { status: 'pending', lastError: message } },
    );
  }

  /** processing -> done | skipped, only if this worker's claim still holds. */
  private async finish(
    schedule: ScheduleRecord,
    status: Extract<ScheduleStatus, 'done' | 'skipped'>,
    outcome: string,
  ) {
    const { modifiedCount } = await this.schedules.updateOne(
      {
        _id: schedule._id,
        status: 'processing',
        claimedAt: schedule.claimedAt,
      },
      {
        $set: {
          status,
          active: false,
          outcome,
          processedAt: new Date(),
        },
      },
    );
    // Another worker reclaimed this schedule as stale; its outcome is theirs
    // to record, so this one must not write a second skip.
    if (modifiedCount === 0) return;
    if (status === 'skipped') {
      this.logger.warn(
        `Schedule ${schedule._id.toString()} skipped: ${outcome}`,
      );
      await this.publishing.clearScheduledStatus(
        schedule.tenantId,
        schedule.contentId,
        schedule.versionId,
      );
      // The system acted, so no actor. (A successful run is recorded as
      // publish.published by publish(), attributed to the scheduler.)
      await this.audit.record({
        tenantId: schedule.tenantId,
        actorId: null,
        action: 'publish.schedule_skipped',
        targetType: 'publish_schedule',
        targetId: schedule._id,
        metadata: {
          contentId: schedule.contentId,
          versionId: schedule.versionId,
          versionNumber: schedule.versionNumber,
          scheduledBy: schedule.createdBy,
          reason: outcome,
        },
      });
    }
  }
}
