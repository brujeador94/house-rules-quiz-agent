import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Database = DatabaseSync;

/** Applied in order, once each. Add a file for every change; never edit one that has shipped. */
const MIGRATIONS = ['schema.sql', '002-front-desk.sql'];

export function openDatabase(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Database): void {
  const applied = Number(db.prepare('PRAGMA user_version').get()?.['user_version'] ?? 0);
  MIGRATIONS.slice(applied).forEach((file, index) => {
    const sql = readFileSync(new URL(file, import.meta.url), 'utf8');
    inTransaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${applied + index + 1}`);
    });
  });
}

/** All or nothing. The work must be synchronous, so nothing else can run in between. */
export function inTransaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
