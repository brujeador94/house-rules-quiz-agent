import { existsSync, readFileSync } from 'node:fs';
import type { z } from 'zod';
import { GoldResultReply } from '../http/contracts.ts';

export type GoldResult = z.infer<typeof GoldResultReply>;

/** Written by "npm run gold" and committed with the code, so the result belongs to a version. */
export const GOLD_RESULT = new URL('../../gold/last-run.json', import.meta.url);

/** The last run of the gold set, for the monitoring page. Null when there is none. */
export function readGoldResult(file: URL = GOLD_RESULT): GoldResult | null {
  if (!existsSync(file)) return null;
  const parsed = GoldResultReply.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  return parsed.success ? parsed.data : null;
}
