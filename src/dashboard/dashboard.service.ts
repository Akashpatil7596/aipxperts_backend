import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CONTENT_STATUSES,
  Content,
  NOT_DELETED,
  type ContentStatus,
} from '../content/schemas/content.schema.js';
import { PublishSchedule } from '../publishing/schemas/publish-schedule.schema.js';

export interface DashboardStats {
  /** Items (each locale counts once), soft-deleted ones excluded. */
  total: number;
  /** Items by the workflow state of their current version. */
  byStatus: Record<ContentStatus, number>;
  /** Active (pending or processing) publish schedules. */
  scheduled: number;
  /** Items with a live version, whatever state their current version is in. */
  live: number;
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectModel(Content.name) private readonly contents: Model<Content>,
    @InjectModel(PublishSchedule.name)
    private readonly schedules: Model<PublishSchedule>,
  ) {}

  async stats(tenantId: string, locale?: string): Promise<DashboardStats> {
    const filter = { tenantId, ...NOT_DELETED, ...(locale && { locale }) };

    const [groups, live, scheduled] = await Promise.all([
      // Aggregation does not cast, so the id is converted here.
      this.contents.aggregate<{ _id: ContentStatus; count: number }>([
        { $match: { ...filter, tenantId: new Types.ObjectId(tenantId) } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      this.contents.countDocuments({
        ...filter,
        publishedVersionId: { $ne: null },
      }),
      this.schedules.countDocuments({
        tenantId,
        active: true,
        ...(locale && { locale }),
      }),
    ]);

    const byStatus = Object.fromEntries(
      CONTENT_STATUSES.map((status) => [status, 0]),
    ) as Record<ContentStatus, number>;
    for (const { _id, count } of groups) {
      if (_id in byStatus) byStatus[_id] = count;
    }
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);

    return { total, byStatus, scheduled, live };
  }
}
