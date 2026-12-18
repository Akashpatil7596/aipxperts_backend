import mongoose, { Types } from 'mongoose';
import { AppendOnlyError } from '../../common/append-only.js';
import { AuditLog, AuditLogSchema } from './audit-log.schema.js';

// No connection and no buffering: the append-only hooks run before any
// network call, so a refused write fails with AppendOnlyError.
const instance = new mongoose.Mongoose();
instance.set('bufferCommands', false);
const Logs = instance.model(AuditLog.name, AuditLogSchema);

const id = new Types.ObjectId();

async function errorOf(op: () => Promise<unknown>): Promise<unknown> {
  try {
    await op();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to fail');
}

describe('AuditLog is append-only', () => {
  it.each([
    [
      'updateOne',
      () => Logs.updateOne({ _id: id }, { $set: { metadata: {} } }),
    ],
    [
      'updateMany',
      () => Logs.updateMany({}, { $set: { action: 'role.created' } }),
    ],
    [
      'findOneAndUpdate',
      () => Logs.findOneAndUpdate({ _id: id }, { $set: { actorId: null } }),
    ],
    ['replaceOne', () => Logs.replaceOne({ _id: id }, {})],
    ['deleteOne', () => Logs.deleteOne({ _id: id })],
    ['deleteMany', () => Logs.deleteMany({})],
    ['findOneAndDelete', () => Logs.findOneAndDelete({ _id: id })],
  ])('refuses %s', async (_name, op) => {
    expect(await errorOf(op)).toBeInstanceOf(AppendOnlyError);
  });

  it('refuses saving a change to an existing record', async () => {
    const log = Logs.hydrate({
      _id: id,
      tenantId: new Types.ObjectId(),
      actorId: new Types.ObjectId(),
      action: 'role.created',
      targetType: 'role',
      targetId: new Types.ObjectId(),
      metadata: {},
    });
    log.action = 'role.deleted';
    expect(await errorOf(() => log.save())).toBeInstanceOf(AppendOnlyError);
  });
});
