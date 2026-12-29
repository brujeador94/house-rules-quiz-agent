import { createHash, randomUUID } from 'node:crypto';
import type { Database } from './database.ts';

export interface Building {
  id: string;
  rulesUrl: string;
  /** From the title of the page. Null until the page was read once. */
  name: string | null;
}

export interface Snapshot {
  id: string;
  sha256: string;
  markdown: string;
  fetchedAt: string;
}

const SELECT_BUILDING = `
  SELECT b.id, b.rules_url AS rulesUrl,
         (SELECT building_name FROM rules_snapshots s WHERE s.building_id = b.id
          ORDER BY s.fetched_at DESC, s.rowid DESC LIMIT 1) AS name
  FROM buildings b`;

export function saveBuilding(db: Database, building: { id: string; rulesUrl: string }, now: Date): void {
  db.prepare(
    `INSERT INTO buildings (id, rules_url, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET rules_url = excluded.rules_url, updated_at = excluded.updated_at
     WHERE rules_url <> excluded.rules_url`,
  ).run(building.id, building.rulesUrl, now.toISOString());
}

export function findBuilding(db: Database, id: string): Building | undefined {
  return db.prepare(`${SELECT_BUILDING} WHERE b.id = ?`).get(id) as Building | undefined;
}

export function listBuildings(db: Database): Building[] {
  return db.prepare(`${SELECT_BUILDING} ORDER BY b.id`).all() as unknown as Building[];
}

export function latestSnapshot(db: Database, buildingId: string): Snapshot | undefined {
  return db
    .prepare(
      `SELECT id, sha256, markdown, fetched_at AS fetchedAt FROM rules_snapshots
       WHERE building_id = ? ORDER BY fetched_at DESC, rowid DESC LIMIT 1`,
    )
    .get(buildingId) as Snapshot | undefined;
}

/** Adds a row only when the page is different from the last time we read it. */
export function saveSnapshot(db: Database, building: Building, name: string, markdown: string, now: Date): Snapshot {
  const sha256 = createHash('sha256').update(markdown).digest('hex');
  const latest = latestSnapshot(db, building.id);
  if (latest?.sha256 === sha256) return latest;
  const snapshot: Snapshot = { id: randomUUID(), sha256, markdown, fetchedAt: now.toISOString() };
  db.prepare(
    `INSERT INTO rules_snapshots (id, building_id, building_name, source_url, sha256, markdown, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(snapshot.id, building.id, name, building.rulesUrl, sha256, markdown, snapshot.fetchedAt);
  return snapshot;
}
