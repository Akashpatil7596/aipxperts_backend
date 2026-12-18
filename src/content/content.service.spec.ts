import type { AuditEntry, AuditService } from '../audit/audit.service.js';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import { duplicateKeyError, query } from '../access/testing.js';
import type { PublishSchedule } from '../publishing/schemas/publish-schedule.schema.js';
import { ContentService } from './content.service.js';
import type { ContentVersion } from './schemas/content-version.schema.js';
import type { Content } from './schemas/content.schema.js';

const TENANT = new Types.ObjectId().toString();
const AUTHOR = new Types.ObjectId().toString();
const CONTENT_ID = new Types.ObjectId();
const CURRENT_VERSION = new Types.ObjectId();
const PUBLISHED_VERSION = new Types.ObjectId();

const v1Snapshot = {
  title: 'First',
  slug: 'first',
  body: 'one',
  contentType: 'article',
  category: null,
};

function storedContent() {
  return {
    _id: CONTENT_ID,
    tenantId: new Types.ObjectId(TENANT),
    translationGroupId: CONTENT_ID,
    locale: 'en',
    title: 'Third',
    slug: 'third',
    body: 'three',
    contentType: 'article',
    category: 'news' as string | null,
    status: 'published',
    currentVersionId: CURRENT_VERSION,
    currentVersionNumber: 3,
    publishedVersionId: PUBLISHED_VERSION as Types.ObjectId | null,
  };
}

function setup({
  found = true,
  slugTaken = false,
  latestVersion = 3,
  moveWins = true,
  restorable = true,
  activeSchedule = false,
} = {}) {
  const contents = {
    findOne: vi.fn(() => query(found ? storedContent() : null)),
    find: vi.fn(() => query([])),
    countDocuments: vi.fn(() => Promise.resolve(0)),
    exists: vi.fn(() => Promise.resolve(slugTaken ? { _id: 'x' } : null)),
    create: vi.fn((doc: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => doc }),
    ),
    deleteOne: vi.fn(() => Promise.resolve({ deletedCount: 1 })),
    findOneAndUpdate: vi.fn(
      (_filter: unknown, update: { $set: Record<string, unknown> }) =>
        query(moveWins ? { ...storedContent(), ...update.$set } : null),
    ),
  };
  const versions = {
    // With an _id: the version to restore. Without: the latest-number lookup.
    findOne: vi.fn((filter: Record<string, unknown>) =>
      filter._id
        ? query(
            restorable
              ? { _id: filter._id, versionNumber: 1, snapshot: v1Snapshot }
              : null,
          )
        : query(latestVersion ? { versionNumber: latestVersion } : null),
    ),
    create: vi.fn((doc: Record<string, unknown>) =>
      Promise.resolve({ _id: new Types.ObjectId(), ...doc }),
    ),
    collection: { deleteOne: vi.fn(() => Promise.resolve()) },
  };
  const schedules = {
    exists: vi.fn((_filter: unknown) =>
      Promise.resolve(activeSchedule ? { _id: 's' } : null),
    ),
  };
  const audit = { record: vi.fn((_entry: AuditEntry) => Promise.resolve()) };
  const service = new ContentService(
    contents as unknown as Model<Content>,
    versions as unknown as Model<ContentVersion>,
    schedules as unknown as Model<PublishSchedule>,
    audit as unknown as AuditService,
  );
  return { service, contents, versions, schedules, audit };
}

const firstArg = (fn: { mock: { calls: unknown[][] } }, call = 0) =>
  fn.mock.calls[call][0] as Record<string, any>;

describe('ContentService', () => {
  describe('create', () => {
    it('creates the item and version 1 in its own translation group', async () => {
      const { service, contents, versions } = setup();
      await service.create(
        TENANT,
        { locale: 'en', title: 'Hi', slug: 'hi', contentType: 'article' },
        AUTHOR,
      );

      const item = firstArg(contents.create);
      expect(item).toMatchObject({
        tenantId: TENANT,
        locale: 'en',
        status: 'draft',
        currentVersionNumber: 1,
        publishedVersionId: null,
        createdBy: AUTHOR,
      });
      expect(item.translationGroupId).toBe(item._id);

      expect(firstArg(versions.create)).toMatchObject({
        _id: item.currentVersionId,
        contentId: item._id,
        tenantId: TENANT,
        versionNumber: 1,
        authorId: AUTHOR,
        reviewStatus: 'draft',
        snapshot: {
          title: 'Hi',
          slug: 'hi',
          body: '',
          contentType: 'article',
          category: null,
        },
      });
    });

    it('answers 409 for a slug used in the same tenant and locale', async () => {
      const { service, contents, versions } = setup();
      contents.create.mockImplementationOnce(() =>
        Promise.reject(
          Object.assign(duplicateKeyError(), {
            keyPattern: { tenantId: 1, locale: 1, slug: 1 },
          }),
        ),
      );

      await expect(
        service.create(
          TENANT,
          { locale: 'en', title: 'Hi', slug: 'hi', contentType: 'article' },
          AUTHOR,
        ),
      ).rejects.toThrow(
        new ConflictException('This slug is already used in this locale'),
      );
      expect(versions.create).not.toHaveBeenCalled();
    });

    it('removes the item again if its first version cannot be written', async () => {
      const { service, contents, versions } = setup();
      versions.create.mockImplementationOnce(() =>
        Promise.reject(new Error('write failed')),
      );

      await expect(
        service.create(
          TENANT,
          { locale: 'en', title: 'Hi', slug: 'hi', contentType: 'article' },
          AUTHOR,
        ),
      ).rejects.toThrow('write failed');
      expect(contents.deleteOne).toHaveBeenCalledWith({
        _id: firstArg(contents.create)._id,
        tenantId: TENANT,
      });
    });
  });

  describe('update', () => {
    it('creates no version when nothing changed', async () => {
      const { service, versions, contents, audit } = setup();
      const result = await service.update(
        TENANT,
        CONTENT_ID.toString(),
        { title: 'Third', body: 'three' },
        AUTHOR,
      );

      expect(versions.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(contents.findOneAndUpdate).not.toHaveBeenCalled();
      expect(result.currentVersionNumber).toBe(3);
    });

    it('appends the next version and leaves the published version alone', async () => {
      const { service, versions, contents, audit } = setup();
      const result = await service.update(
        TENANT,
        CONTENT_ID.toString(),
        { title: 'Fourth' },
        AUTHOR,
      );

      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT,
          actorId: AUTHOR,
          action: 'content.updated',
          targetType: 'content',
          metadata: expect.objectContaining({
            versionNumber: 4,
            changedFields: ['title'],
          }),
        }),
      );

      expect(firstArg(versions.create)).toMatchObject({
        versionNumber: 4,
        authorId: AUTHOR,
        reviewStatus: 'draft',
        restoredFromVersionNumber: null,
        snapshot: { title: 'Fourth', slug: 'third', body: 'three' },
      });

      const [filter, update] = contents.findOneAndUpdate.mock.calls[0];
      // Moves only if still on the version this edit was based on, and not
      // deleted meanwhile.
      expect(filter).toEqual({
        _id: CONTENT_ID,
        tenantId: new Types.ObjectId(TENANT),
        currentVersionId: CURRENT_VERSION,
        deletedAt: null,
      });
      expect(update.$set).toMatchObject({
        title: 'Fourth',
        status: 'draft',
        currentVersionNumber: 4,
      });
      expect(update.$set).not.toHaveProperty('publishedVersionId');
      expect(result!.publishedVersionId).toBe(PUBLISHED_VERSION);
    });

    it('clears the category when sent null', async () => {
      const { service, versions } = setup();
      await service.update(
        TENANT,
        CONTENT_ID.toString(),
        { category: null },
        AUTHOR,
      );
      expect(firstArg(versions.create).snapshot.category).toBeNull();
    });

    it('returns 404 for content of another tenant', async () => {
      const { service, contents } = setup({ found: false });

      await expect(
        service.update(TENANT, CONTENT_ID.toString(), { title: 'x' }, AUTHOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(contents.findOne).toHaveBeenCalledWith({
        _id: CONTENT_ID.toString(),
        tenantId: TENANT,
        deletedAt: null,
      });
    });

    it('answers 409 before writing a version when the new slug is taken', async () => {
      const { service, versions } = setup({ slugTaken: true });

      await expect(
        service.update(
          TENANT,
          CONTENT_ID.toString(),
          { slug: 'taken' },
          AUTHOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(versions.create).not.toHaveBeenCalled();
    });

    it('answers 409 when a concurrent edit took the same version number', async () => {
      const { service, versions } = setup();
      versions.create.mockImplementationOnce(() =>
        Promise.reject(duplicateKeyError()),
      );

      await expect(
        service.update(TENANT, CONTENT_ID.toString(), { title: 'x' }, AUTHOR),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('answers 409 and drops its version when a concurrent edit moved the item first', async () => {
      const { service, versions } = setup({ moveWins: false });

      await expect(
        service.update(TENANT, CONTENT_ID.toString(), { title: 'x' }, AUTHOR),
      ).rejects.toBeInstanceOf(ConflictException);
      const created = await versions.create.mock.results[0].value;
      expect(versions.collection.deleteOne).toHaveBeenCalledWith({
        _id: created._id,
      });
    });
  });

  describe('restore', () => {
    it("restoring version 1 when version 3 is current creates version 4 with version 1's snapshot", async () => {
      const { service, versions, audit } = setup();
      const v1 = new Types.ObjectId().toString();
      const result = await service.restore(
        TENANT,
        CONTENT_ID.toString(),
        v1,
        AUTHOR,
      );

      expect(versions.findOne).toHaveBeenCalledWith({
        _id: v1,
        contentId: CONTENT_ID,
        tenantId: TENANT,
      });
      expect(firstArg(versions.create)).toMatchObject({
        versionNumber: 4,
        snapshot: v1Snapshot,
        restoredFromVersionNumber: 1,
      });
      expect(result).toMatchObject({ title: 'First', currentVersionNumber: 4 });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'content.restored',
          metadata: expect.objectContaining({
            versionNumber: 4,
            restoredFromVersionNumber: 1,
          }),
        }),
      );
      expect(result.publishedVersionId).toBe(PUBLISHED_VERSION);
    });

    it('returns 404 for a version of another item or tenant', async () => {
      const { service, versions } = setup({ restorable: false });

      await expect(
        service.restore(
          TENANT,
          CONTENT_ID.toString(),
          new Types.ObjectId().toString(),
          AUTHOR,
        ),
      ).rejects.toThrow(new NotFoundException('Version not found'));
      expect(versions.create).not.toHaveBeenCalled();
    });

    it('refuses to restore a version identical to the current content', async () => {
      const { service, contents } = setup();
      contents.findOne.mockReturnValueOnce(
        query({ ...storedContent(), ...v1Snapshot }),
      );

      await expect(
        service.restore(
          TENANT,
          CONTENT_ID.toString(),
          new Types.ObjectId().toString(),
          AUTHOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('translations', () => {
    it('creates a variant in the same group with its own version 1', async () => {
      const { service, contents, versions } = setup();
      await service.createTranslation(
        TENANT,
        CONTENT_ID.toString(),
        { locale: 'pt-BR', title: 'Terceiro', slug: 'terceiro' },
        AUTHOR,
      );

      const item = firstArg(contents.create);
      expect(item).toMatchObject({
        translationGroupId: CONTENT_ID,
        locale: 'pt-BR',
        title: 'Terceiro',
        // Taken from the source item when not sent.
        body: 'three',
        contentType: 'article',
        category: 'news',
        status: 'draft',
        publishedVersionId: null,
        currentVersionNumber: 1,
      });
      expect(item._id).not.toEqual(CONTENT_ID);
      expect(firstArg(versions.create)).toMatchObject({ versionNumber: 1 });
    });

    it('answers 409 when the group already has that locale', async () => {
      const { service, contents } = setup();
      contents.create.mockImplementationOnce(() =>
        Promise.reject(
          Object.assign(duplicateKeyError(), {
            keyPattern: { tenantId: 1, translationGroupId: 1, locale: 1 },
          }),
        ),
      );

      await expect(
        service.createTranslation(
          TENANT,
          CONTENT_ID.toString(),
          { locale: 'en', title: 'Dup', slug: 'dup' },
          AUTHOR,
        ),
      ).rejects.toThrow(
        new ConflictException(
          'This content already has a variant in that locale',
        ),
      );
    });
  });

  describe('remove', () => {
    const draft = () => ({
      ...storedContent(),
      status: 'draft',
      publishedVersionId: null,
    });

    it('soft-deletes an unpublished item, guarding against live states in the same write', async () => {
      const { service, contents, audit } = setup();
      contents.findOneAndUpdate.mockReturnValueOnce(query(draft()));

      await expect(
        service.remove(TENANT, CONTENT_ID.toString(), AUTHOR),
      ).resolves.toBeUndefined();

      const [filter, update] = contents.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({
        _id: CONTENT_ID.toString(),
        tenantId: TENANT,
        deletedAt: null,
        publishedVersionId: null,
        status: { $ne: 'scheduled' },
      });
      expect(update.$set).toEqual({
        deletedAt: expect.any(Date),
        deletedBy: AUTHOR,
      });
      expect(contents.deleteOne).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'content.deleted', actorId: AUTHOR }),
      );
    });

    it('refuses while the item is published', async () => {
      const { service, contents } = setup(); // stored item is published
      contents.findOneAndUpdate.mockReturnValueOnce(query(null));

      await expect(
        service.remove(TENANT, CONTENT_ID.toString(), AUTHOR),
      ).rejects.toThrow(
        new ConflictException(
          'Content is published; unpublish it before deleting',
        ),
      );
    });

    it('refuses while any schedule for the item is active, even for a non-current version', async () => {
      const { service, contents, schedules } = setup({ activeSchedule: true });

      await expect(
        service.remove(TENANT, CONTENT_ID.toString(), AUTHOR),
      ).rejects.toThrow(/cancel the schedule/);
      expect(schedules.exists).toHaveBeenCalledWith({
        tenantId: TENANT,
        contentId: CONTENT_ID.toString(),
        active: true,
      });
      expect(contents.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses while the item is scheduled', async () => {
      const { service, contents } = setup();
      contents.findOneAndUpdate.mockReturnValueOnce(query(null));
      contents.findOne.mockReturnValueOnce(
        query({ ...draft(), status: 'scheduled' }),
      );

      await expect(
        service.remove(TENANT, CONTENT_ID.toString(), AUTHOR),
      ).rejects.toThrow(/cancel the schedule/);
    });

    it('returns 404 for a missing, already deleted or other-tenant item', async () => {
      const { service, contents } = setup({ found: false });
      contents.findOneAndUpdate.mockReturnValueOnce(query(null));

      await expect(
        service.remove(TENANT, CONTENT_ID.toString(), AUTHOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('list', () => {
    it('filters by tenant plus the requested filters and sorts stably', async () => {
      const { service, contents } = setup();
      const chain: Record<string, unknown> = {};
      const sort = vi.fn(() => chain);
      Object.assign(chain, {
        select: () => chain,
        sort,
        skip: () => chain,
        limit: () => chain,
        lean: () => Promise.resolve([]),
      });
      contents.find.mockReturnValueOnce(chain as never);

      await service.list(TENANT, {
        page: 2,
        limit: 10,
        search: 'hello',
        status: 'draft',
        locale: 'pt-BR',
        contentType: 'article',
        category: 'news',
        sortBy: 'title',
        sortOrder: 'asc',
      });

      expect(firstArg(contents.find)).toMatchObject({
        tenantId: TENANT,
        deletedAt: null,
        status: 'draft',
        locale: 'pt-BR',
        contentType: 'article',
        category: 'news',
        $or: [{ title: /hello/i }, { slug: /hello/i }],
      });
      expect(sort).toHaveBeenCalledWith({ title: 1, _id: 1 });
    });
  });
});
