import type { Query, Schema } from 'mongoose';

export class AppendOnlyError extends Error {
  constructor(collection: string, detail: string) {
    super(`${collection} records are append-only: ${detail}`);
  }
}

/** Root paths an update document touches, across operators and plain keys. */
function touchedPaths(update: Record<string, unknown>): string[] {
  return Object.entries(update).flatMap(([key, value]) =>
    key.startsWith('$')
      ? Object.keys((value ?? {}) as object).map((p) => p.split('.')[0])
      : [key.split('.')[0]],
  );
}

/**
 * Makes a schema append-only: inserts are allowed; updates may only touch
 * `mutablePaths`; replaces and deletes are refused. Checked in Mongoose
 * middleware, so it holds for every write through the model. Code that must
 * undo its own just-inserted record can go through `Model.collection`.
 */
export function makeAppendOnly(
  schema: Schema,
  collection: string,
  mutablePaths: ReadonlySet<string> = new Set(),
): void {
  const refuse = (detail: string) => {
    throw new AppendOnlyError(collection, detail);
  };

  schema.pre(
    ['updateOne', 'updateMany', 'findOneAndUpdate'],
    { document: false, query: true },
    function (this: Query<unknown, unknown>) {
      const update = this.getUpdate();
      if (Array.isArray(update)) refuse('pipeline updates are not allowed');
      const blocked = touchedPaths(
        (update ?? {}) as Record<string, unknown>,
      ).filter((p) => !mutablePaths.has(p));
      if (blocked.length > 0) refuse(`cannot change ${blocked.join(', ')}`);
    },
  );

  schema.pre(
    [
      'replaceOne',
      'findOneAndReplace',
      'deleteOne',
      'deleteMany',
      'findOneAndDelete',
    ],
    { document: false, query: true },
    () => refuse('records cannot be replaced or deleted'),
  );

  schema.pre('deleteOne', { document: true, query: false }, () =>
    refuse('records cannot be deleted'),
  );

  schema.pre('save', function () {
    if (this.isNew) return;
    const blocked = this.modifiedPaths({ includeChildren: false })
      .map((p) => p.split('.')[0])
      .filter((p) => !mutablePaths.has(p));
    if (blocked.length > 0) refuse(`cannot change ${blocked.join(', ')}`);
  });
}
