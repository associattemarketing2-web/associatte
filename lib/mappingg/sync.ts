// lib/mappingg/sync.ts
//
// Copies Mappingg's public projects into Associatte's own Postgres database.
//
// Mappingg is the source of truth and is ONLY READ, over its public HTTPS API — the
// same endpoints mappingg.com and the Mappingg app use:
//   GET /api/db?op={pins select}         every public pin (light columns), one request
//   GET /api/project-quickview?n=<num>   one project's full public details
// Nothing is ever sent to Mappingg except these GET requests. To keep the load on
// Mappingg small, the details are fetched only for new or changed pins, at most
// `maxDetails` per run, about one request per second.
//
// Associatte's own edits live in project_overrides and are never touched here.

import { db, ensureSchema } from './db';

export const MAPPINGG_ORIGIN = (process.env.MAPPINGG_ORIGIN || 'https://www.mappingg.com').replace(/\/+$/, '');

const LIST_COLUMNS =
  'id,number,title,type,status,price,configuration,sqft,location,developer,lat,lng,updated_at,created_at,possession_timeline,launch_date,rera_number,image,description,key_usp,field_visibility,youtube_video_url';

export interface MappinggRow {
  id: string;
  number: number;
  title?: string;
  type?: string;
  status?: string;
  price?: string;
  configuration?: string;
  sqft?: string;
  location?: string;
  developer?: string;
  lat?: number | string;
  lng?: number | string;
  updated_at?: string;
  created_at?: string;
  possession_timeline?: string;
  launch_date?: string;
  rera_number?: string;
  image?: string;
  description?: string;
  key_usp?: string;
  field_visibility?: Record<string, boolean> | null;
  youtube_video_url?: string;
}

const UA = 'AssociatteSync/1.0 (+https://www.associatte.com)';

async function getJson<T>(path: string): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${MAPPINGG_ORIGIN}${path}`, { headers: { Accept: 'application/json', 'User-Agent': UA }, cache: 'no-store' });
      if (r.status === 404) return null as T;
      if (r.ok) return (await r.json()) as T;
      last = new Error(`${r.status} ${path}`);
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) {
      last = e;
    }
    await new Promise((s) => setTimeout(s, 2000 * (i + 1)));
  }
  throw last;
}

// Same rules as mappingg.com (lib/seo/project-filter.ts): offices, advisory pins and land parcels are not projects.
const NON_PROJECT_TYPES = new Set(['land parcel', 'land', 'office', 'advisory']);
const OFFICE_TITLE = /\b(advisory|head office|our office|corporate office)\b/i;
const URL_LIKE = /(^|\s)(https?:\/\/|www\.)|\.(com|in|co\.in|net|org)\b/i;
const PHONE_ONLY = /^\+?\d[\d\s-]{8,}$/;
export function isPropertyProject(p: Pick<MappinggRow, 'type' | 'title' | 'price' | 'configuration'>): boolean {
  if (NON_PROJECT_TYPES.has(String(p.type || '').trim().toLowerCase())) return false;
  if (OFFICE_TITLE.test(p.title || '')) return false;
  const price = String(p.price || '').trim();
  if (price && URL_LIKE.test(price) && !/₹|\d\s*(cr|lac|lakh|l\b)/i.test(price)) return false;
  if (PHONE_ONLY.test(String(p.configuration || '').trim())) return false;
  return true;
}

const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Mappingg's own project slug (/projects/<slug> on mappingg.com), else name + locality + number. */
function slugFor(row: MappinggRow, quick: { href?: string } | null): string {
  const fromHref = /\/projects\/([a-z0-9-]+)$/.exec(String(quick?.href || ''))?.[1];
  if (fromHref) return fromHref;
  const loc = String(row.location || '').split(',')[0];
  return [slugify(row.title || 'project'), slugify(loc), String(row.number)].filter(Boolean).join('-');
}

/** Changes whenever Mappingg edits the pin. */
const versionOf = (row: MappinggRow) => `${row.updated_at || ''}|${row.title || ''}|${row.price || ''}|${row.status || ''}`;

export interface SyncResult {
  listed: number;
  added: number;
  updated: number;
  removed: number;
  details: number;
  pending: number;
}

/**
 * One sync pass. `maxDetails` bounds the detail requests sent to Mappingg in this run
 * (a cron run keeps it small; the first backfill from scripts/ can pass a large number).
 */
export async function syncFromMappingg({ maxDetails = 40, delayMs = 900 }: { maxDetails?: number; delayMs?: number } = {}): Promise<SyncResult> {
  await ensureSchema();
  const pool = db();
  const run = await pool.query<{ id: number }>('INSERT INTO mappingg_sync_runs DEFAULT VALUES RETURNING id');
  const runId = run.rows[0].id;
  try {
    const op = { table: 'pins', action: 'select', columns: LIST_COLUMNS };
    const res = await getJson<{ data: MappinggRow[] | null; error: unknown }>(`/api/db?op=${encodeURIComponent(JSON.stringify(op))}`);
    if (!res || !Array.isArray(res.data)) throw new Error('Mappingg returned no project list');
    const rows = res.data.filter((r) => r && r.id && Number.isInteger(Number(r.number)) && isPropertyProject(r));
    // A broken or empty answer must never wipe the copy.
    if (rows.length < 50) throw new Error(`Mappingg listed only ${rows.length} projects — not trusted, nothing changed`);

    const { rows: existing } = await pool.query<{ number: number; slug: string; row_version: string; quick_version: string | null; removed_at: Date | null }>(
      'SELECT number, slug, row_version, quick_version, removed_at FROM mappingg_projects',
    );
    const byNumber = new Map(existing.map((e) => [e.number, e]));
    const seen = new Set<number>();
    let added = 0, updated = 0;

    for (const row of rows) {
      const number = Number(row.number);
      seen.add(number);
      const version = versionOf(row);
      const old = byNumber.get(number);
      if (!old) {
        await pool.query(
          `INSERT INTO mappingg_projects (number, pin_id, slug, row, row_version, source_updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (number) DO NOTHING`,
          [number, row.id, slugFor(row, null), row, version, row.updated_at || null],
        );
        added++;
      } else if (old.row_version !== version || old.removed_at) {
        await pool.query(
          `UPDATE mappingg_projects SET row = $2, row_version = $3, source_updated_at = $4, pin_id = $5, removed_at = NULL, synced_at = now() WHERE number = $1`,
          [number, row, version, row.updated_at || null, row.id],
        );
        updated++;
      }
    }

    // Projects no longer public on Mappingg leave Associatte too (kept in the table, marked removed).
    const gone = existing.filter((e) => !seen.has(e.number) && !e.removed_at).map((e) => e.number);
    if (gone.length) await pool.query('UPDATE mappingg_projects SET removed_at = now() WHERE number = ANY($1::int[])', [gone]);

    // Details for new / changed projects, newest first, a few per run.
    const { rows: todo } = await pool.query<{ number: number; row_version: string; slug: string; row: MappinggRow }>(
      `SELECT number, row_version, slug, row FROM mappingg_projects
        WHERE removed_at IS NULL AND (quick_version IS DISTINCT FROM row_version)
        ORDER BY quick_version IS NULL DESC, source_updated_at DESC NULLS LAST LIMIT $1`,
      [maxDetails],
    );
    let details = 0;
    for (const t of todo) {
      const quick = await getJson<Record<string, unknown> | null>(`/api/project-quickview?n=${t.number}`).catch(() => undefined);
      if (quick === undefined) continue; // try again next run
      const slug = slugFor(t.row, quick as { href?: string } | null);
      await pool.query(
        `UPDATE mappingg_projects
            SET quick = $2, quick_version = $3, synced_at = now(),
                old_slugs = CASE WHEN slug <> $4 AND NOT (slug = ANY(old_slugs)) THEN array_append(old_slugs, slug) ELSE old_slugs END,
                slug = $4
          WHERE number = $1 AND NOT EXISTS (SELECT 1 FROM mappingg_projects o WHERE o.slug = $4 AND o.number <> $1)`,
        [t.number, quick, t.row_version, slug],
      );
      details++;
      if (delayMs) await new Promise((s) => setTimeout(s, delayMs));
    }

    const { rows: p } = await pool.query<{ n: string }>(
      'SELECT count(*) n FROM mappingg_projects WHERE removed_at IS NULL AND quick_version IS DISTINCT FROM row_version',
    );
    const result = { listed: rows.length, added, updated, removed: gone.length, details, pending: Number(p[0].n) };
    await pool.query(
      'UPDATE mappingg_sync_runs SET finished_at = now(), ok = true, listed = $2, added = $3, updated = $4, removed = $5, details = $6, pending = $7 WHERE id = $1',
      [runId, result.listed, added, updated, gone.length, details, result.pending],
    );
    return result;
  } catch (e) {
    await pool.query('UPDATE mappingg_sync_runs SET finished_at = now(), ok = false, error = $2 WHERE id = $1', [runId, String((e as Error)?.message || e).slice(0, 500)]).catch(() => undefined);
    throw e;
  }
}

/** When the last successful sync finished, or null. */
export async function lastSyncAt(): Promise<Date | null> {
  await ensureSchema();
  const { rows } = await db().query<{ t: Date | null }>('SELECT max(finished_at) t FROM mappingg_sync_runs WHERE ok');
  return rows[0]?.t ?? null;
}
