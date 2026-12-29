import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { openDatabase } from '../src/store/database.ts';

describe('the database', () => {
  it('of an earlier version is brought up to date and keeps its data', (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'quiz-'));
    t.after(() => rmSync(folder, { recursive: true }));
    const path = join(folder, 'quiz.db');

    const old = new DatabaseSync(path);
    old.exec(readFileSync(new URL('../src/store/schema.sql', import.meta.url), 'utf8'));
    old.exec(`PRAGMA user_version = 1;
      INSERT INTO buildings VALUES ('hill-house', 'https://x.example/rules.md', '2026-12-01');
      INSERT INTO invitations VALUES ('i1', 'hill-house', 'BOOK-1', 'hash', '2026-12-01', '2027-01-01');`);
    old.close();

    for (const start of ['first', 'second']) {
      const db = openDatabase(path);
      const row = db.prepare('SELECT guest_ref, arrives_on, explained_at FROM invitations').get();
      assert.deepEqual({ ...row }, { guest_ref: 'BOOK-1', arrives_on: null, explained_at: null }, `${start} start`);
      assert.equal(db.prepare('SELECT count(*) AS n FROM rule_questions').get()?.['n'], 0);
      db.close();
    }
  });
});
