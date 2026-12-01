import type * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

export type WritableDatabase = SQLite.SQLiteDatabase;

// Expo SQLite web transactions share one connection. Queue only multi-statement
// repository transactions so a second BEGIN cannot interrupt an active owner.
const writeTransactionTails = new WeakMap<SQLite.SQLiteDatabase, Promise<void>>();

export async function runWriteTransaction(
  db: SQLite.SQLiteDatabase,
  task: (txn: WritableDatabase) => Promise<void>,
) {
  const predecessor = writeTransactionTails.get(db) ?? Promise.resolve();
  const operation = predecessor.catch(() => undefined).then(async () => {
    if (Platform.OS === 'web') {
      await db.withTransactionAsync(async () => task(db));
      return;
    }

    await db.withExclusiveTransactionAsync(task);
  });
  const tail = operation.then(() => undefined, () => undefined);
  writeTransactionTails.set(db, tail);

  try {
    await operation;
  } finally {
    if (writeTransactionTails.get(db) === tail) {
      writeTransactionTails.delete(db);
    }
  }
}

