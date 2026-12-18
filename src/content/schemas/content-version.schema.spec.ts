import mongoose, { Types } from 'mongoose';
import { AppendOnlyError } from '../../common/append-only.js';
import {
  ContentVersion,
  ContentVersionSchema,
} from './content-version.schema.js';

// A private Mongoose instance with no connection and no buffering: hooks run
// before any network call, so a refused write fails with AppendOnlyError
// and an allowed one fails later, for lack of a connection.
const instance = new mongoose.Mongoose();
instance.set('bufferCommands', false);
const Versions = instance.model(ContentVersion.name, ContentVersionSchema);

const id = new Types.ObjectId();

async function errorOf(op: () => Promise<unknown>): Promise<unknown> {
  try {
    await op();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to fail');
}

function existingVersion() {
  return Versions.hydrate({
    _id: id,
    contentId: new Types.ObjectId(),
    tenantId: new Types.ObjectId(),
    versionNumber: 1,
    snapshot: { title: 'T', slug: 't', body: '', contentType: 'article' },
    authorId: new Types.ObjectId(),
    reviewStatus: 'draft',
  });
}

describe('ContentVersion immutability', () => {
  it.each([
    ['$set snapshot', { $set: { 'snapshot.title': 'changed' } }],
    ['$set versionNumber', { $set: { versionNumber: 9 } }],
    ['$unset authorId', { $unset: { authorId: 1 } }],
    ['a plain field', { contentId: new Types.ObjectId() }],
  ])('refuses an update touching %s', async (_label, update) => {
    expect(
      await errorOf(() => Versions.updateOne({ _id: id }, update)),
    ).toBeInstanceOf(AppendOnlyError);
    expect(
      await errorOf(() => Versions.findOneAndUpdate({ _id: id }, update)),
    ).toBeInstanceOf(AppendOnlyError);
  });

  it('allows an update of reviewStatus only', async () => {
    const error = await errorOf(() =>
      Versions.updateOne({ _id: id }, { $set: { reviewStatus: 'in_review' } }),
    );
    expect(error).not.toBeInstanceOf(AppendOnlyError);
  });

  it('refuses deletes and replaces', async () => {
    for (const op of [
      () => Versions.deleteOne({ _id: id }),
      () => Versions.deleteMany({}),
      () => Versions.findOneAndDelete({ _id: id }),
      () => Versions.replaceOne({ _id: id }, {}),
    ]) {
      expect(await errorOf(op)).toBeInstanceOf(AppendOnlyError);
    }
    expect(await errorOf(() => existingVersion().deleteOne())).toBeInstanceOf(
      AppendOnlyError,
    );
  });

  it('refuses saving a changed snapshot on an existing version', async () => {
    const version = existingVersion();
    version.snapshot.title = 'changed';
    expect(await errorOf(() => version.save())).toBeInstanceOf(AppendOnlyError);
  });

  it('allows saving a changed reviewStatus on an existing version', async () => {
    const version = existingVersion();
    version.reviewStatus = 'approved';
    expect(await errorOf(() => version.save())).not.toBeInstanceOf(
      AppendOnlyError,
    );
  });
});
