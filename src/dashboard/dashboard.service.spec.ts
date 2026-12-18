import { Types, type Model } from 'mongoose';
import type { Content } from '../content/schemas/content.schema.js';
import type { PublishSchedule } from '../publishing/schemas/publish-schedule.schema.js';
import { DashboardService } from './dashboard.service.js';

const TENANT = new Types.ObjectId().toString();

function setup() {
  const contents = {
    aggregate: vi.fn((_pipeline: Record<string, any>[]) =>
      Promise.resolve([
        { _id: 'draft', count: 4 },
        { _id: 'published', count: 2 },
        { _id: 'scheduled', count: 1 },
      ]),
    ),
    countDocuments: vi.fn((_filter: Record<string, unknown>) =>
      Promise.resolve(3),
    ),
  };
  const schedules = {
    countDocuments: vi.fn((_filter: Record<string, unknown>) =>
      Promise.resolve(1),
    ),
  };
  const service = new DashboardService(
    contents as unknown as Model<Content>,
    schedules as unknown as Model<PublishSchedule>,
  );
  return { service, contents, schedules };
}

describe('DashboardService.stats', () => {
  it('counts every status of the tenant, zero-filling the absent ones', async () => {
    const { service } = setup();
    await expect(service.stats(TENANT)).resolves.toEqual({
      total: 7,
      byStatus: {
        draft: 4,
        in_review: 0,
        approved: 0,
        rejected: 0,
        scheduled: 1,
        published: 2,
      },
      scheduled: 1,
      live: 3,
    });
  });

  it('matches the tenant as an ObjectId and leaves deleted items out', async () => {
    const { service, contents, schedules } = setup();
    await service.stats(TENANT);

    const [match] = contents.aggregate.mock.calls[0][0];
    // Aggregation does not cast: a string tenant id would match nothing.
    expect(match.$match).toEqual({
      tenantId: new Types.ObjectId(TENANT),
      deletedAt: null,
    });
    expect(contents.countDocuments).toHaveBeenCalledWith({
      tenantId: TENANT,
      deletedAt: null,
      publishedVersionId: { $ne: null },
    });
    expect(schedules.countDocuments).toHaveBeenCalledWith({
      tenantId: TENANT,
      active: true,
    });
  });

  it('narrows every count to one locale when asked', async () => {
    const { service, contents, schedules } = setup();
    await service.stats(TENANT, 'fr');

    expect(contents.aggregate.mock.calls[0][0][0].$match).toMatchObject({
      locale: 'fr',
    });
    expect(contents.countDocuments.mock.calls[0][0]).toMatchObject({
      locale: 'fr',
    });
    expect(schedules.countDocuments.mock.calls[0][0]).toMatchObject({
      locale: 'fr',
    });
  });
});
