import { Types, type Model } from 'mongoose';
import { AuditService } from './audit.service.js';
import type { AuditLog } from './schemas/audit-log.schema.js';

const TENANT = new Types.ObjectId().toString();

function setup() {
  const page = {
    sort: vi.fn((_order: unknown) => page),
    skip: vi.fn((_n: number) => page),
    limit: vi.fn((_n: number) => page),
    populate: vi.fn((_opts: unknown) => page),
    lean: () => Promise.resolve([{ action: 'content.created' }]),
  };
  const logs = {
    create: vi.fn((_doc: Record<string, unknown>) => Promise.resolve({})),
    find: vi.fn((_filter: Record<string, unknown>) => page),
    countDocuments: vi.fn((_filter: Record<string, unknown>) =>
      Promise.resolve(41),
    ),
  };
  const service = new AuditService(logs as unknown as Model<AuditLog>);
  return { service, logs, page };
}

describe('AuditService', () => {
  it('writes the entry, with empty metadata when none is given', async () => {
    const { service, logs } = setup();
    const targetId = new Types.ObjectId();
    await service.record({
      tenantId: TENANT,
      actorId: null,
      action: 'publish.schedule_skipped',
      targetType: 'publish_schedule',
      targetId,
    });

    expect(logs.create).toHaveBeenCalledWith({
      tenantId: TENANT,
      actorId: null,
      action: 'publish.schedule_skipped',
      targetType: 'publish_schedule',
      targetId,
      metadata: {},
    });
  });

  it('does not fail the action when the audit write fails', async () => {
    const { service, logs } = setup();
    logs.create.mockImplementationOnce(() =>
      Promise.reject(new Error('disk full')),
    );

    await expect(
      service.record({
        tenantId: TENANT,
        actorId: 'u',
        action: 'role.deleted',
        targetType: 'role',
        targetId: 'r',
      }),
    ).resolves.toBeUndefined();
  });

  it('lists only the context tenant, newest first, with the filters given', async () => {
    const { service, logs, page } = setup();
    const from = new Date('2026-12-01T00:00:00Z');
    const result = await service.list(TENANT, {
      page: 3,
      limit: 20,
      action: 'review.rejected',
      targetType: 'content_version',
      from,
    });

    const expected = {
      tenantId: TENANT,
      action: 'review.rejected',
      targetType: 'content_version',
      createdAt: { $gte: from },
    };
    expect(logs.find).toHaveBeenCalledWith(expected);
    expect(logs.countDocuments).toHaveBeenCalledWith(expected);
    expect(page.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(page.skip).toHaveBeenCalledWith(40);
    expect(page.limit).toHaveBeenCalledWith(20);
    expect(result).toMatchObject({ total: 41, page: 3, limit: 20 });
    expect(result.items).toHaveLength(1);
  });
});
