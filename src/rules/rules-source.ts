import type { HouseRules } from '../domain/quiz.ts';
import { latestSnapshot, saveSnapshot, type Building, type Snapshot } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { fetchRulesPage, RulesUnavailableError } from './fetch-rules.ts';
import { parseRules } from './parse-rules.ts';

export interface LoadedRules {
  snapshot: Snapshot;
  house: HouseRules;
}

/** A page we could not read the last time we tried. Guests get the version from readAt. */
export interface PageProblem {
  buildingId: string;
  since: Date;
  reason: string;
  readAt: string | null;
}

export interface RulesSource {
  /** The current rules. Set fresh to skip the short cache. */
  load(building: Building, options?: { fresh?: boolean }): Promise<LoadedRules>;
  /** The pages that are down right now. */
  problems(): PageProblem[];
}

const CACHE_MS = 5 * 60 * 1000;

export function createRulesSource(deps: {
  db: Database;
  allowedHosts: readonly string[];
  now: () => Date;
  onStale: (building: Building, reason: string) => void;
}): RulesSource {
  const { db, allowedHosts, now, onStale } = deps;
  const cache = new Map<string, { url: string; at: number; loaded: LoadedRules }>();
  const down = new Map<string, PageProblem>();

  return {
    problems: () => [...down.values()],

    async load(building, { fresh = false } = {}) {
      const cached = cache.get(building.id);
      if (!fresh && cached?.url === building.rulesUrl && now().getTime() - cached.at < CACHE_MS) return cached.loaded;

      let loaded: LoadedRules;
      try {
        const markdown = await fetchRulesPage(building.rulesUrl, { allowedHosts });
        const house = parseRules(markdown);
        loaded = { house, snapshot: saveSnapshot(db, building, house.buildingName, markdown, now()) };
        down.delete(building.id);
      } catch (error) {
        if (!(error instanceof RulesUnavailableError)) throw error;
        // The page is down, but we read it before. Guests can continue with that version.
        const last = latestSnapshot(db, building.id);
        const since = down.get(building.id)?.since ?? now();
        down.set(building.id, { buildingId: building.id, since, reason: error.message, readAt: last?.fetchedAt ?? null });
        if (!last) throw error;
        onStale(building, error.message);
        loaded = { house: parseRules(last.markdown), snapshot: last };
      }
      cache.set(building.id, { url: building.rulesUrl, at: now().getTime(), loaded });
      return loaded;
    },
  };
}
