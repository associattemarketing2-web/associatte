// lib/mappingg/auto.ts
//
// Keeps Associatte's copy of the Mappingg projects fresh without depending on a
// paid cron plan: the Vercel cron (vercel.json) runs it, and pages that list
// Mappingg projects call `syncSoon()` through `after()`, which starts a small
// sync at most once every 10 minutes. Each run reads Mappingg's public API only.

import { db, ensureSchema, hasDatabase } from './db';
import { syncFromMappingg, type SyncResult } from './sync';

const MIN_GAP_MS = 10 * 60 * 1000;

/** Runs a sync unless one finished in the last 10 minutes or is running now. Never throws. */
export async function syncIfStale(maxDetails = 25): Promise<SyncResult | null> {
  if (!hasDatabase()) return null;
  try {
    await ensureSchema();
    const { rows } = await db().query<{ last_ok: Date | null; running: Date | null }>(
      `SELECT max(finished_at) FILTER (WHERE ok) AS last_ok,
              max(started_at) FILTER (WHERE finished_at IS NULL AND started_at > now() - interval '5 minutes') AS running
         FROM mappingg_sync_runs`,
    );
    const { last_ok, running } = rows[0] || {};
    if (running) return null;
    if (last_ok && Date.now() - new Date(last_ok).getTime() < MIN_GAP_MS) return null;
    return await syncFromMappingg({ maxDetails });
  } catch (e) {
    console.error('[mappingg] sync failed:', (e as Error)?.message || e);
    return null;
  }
}
