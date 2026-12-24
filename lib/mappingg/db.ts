// lib/mappingg/db.ts
//
// Associatte's OWN Postgres database (DATABASE_URL in Associatte's env). It is a
// separate database from Mappingg's: it only holds Associatte's copy of the
// Mappingg projects (mappingg_projects), Associatte's own edits on top of them
// (project_overrides) and the sync log. Nothing here ever connects to Mappingg's
// database — Mappingg is read through its public HTTPS API (lib/mappingg/sync.ts).

import { Pool } from 'pg';

let pool: Pool | null = null;
let ready: Promise<void> | null = null;

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

export function db(): Pool {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL (Associatte Postgres) is not set');
  if (!pool) {
    const url = new URL(process.env.DATABASE_URL);
    const local = /^(localhost|127\.0\.0\.1)$/.test(url.hostname) || url.searchParams.get('sslmode') === 'disable';
    url.searchParams.delete('sslmode');
    pool = new Pool({
      connectionString: url.toString(),
      ssl: local ? undefined : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
    });
  }
  return pool;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mappingg_projects (
  number            integer PRIMARY KEY,
  pin_id            text UNIQUE NOT NULL,
  slug              text UNIQUE NOT NULL,
  old_slugs         text[] NOT NULL DEFAULT '{}',
  row               jsonb NOT NULL,
  quick             jsonb,
  row_version       text,
  quick_version     text,
  source_updated_at timestamptz,
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  synced_at         timestamptz NOT NULL DEFAULT now(),
  removed_at        timestamptz
);
CREATE INDEX IF NOT EXISTS mappingg_projects_old_slugs ON mappingg_projects USING gin (old_slugs);
CREATE TABLE IF NOT EXISTS project_overrides (
  number     integer PRIMARY KEY,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
CREATE TABLE IF NOT EXISTS mappingg_sync_runs (
  id          serial PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  listed      integer,
  added       integer,
  updated     integer,
  removed     integer,
  details     integer,
  pending     integer,
  error       text
);`;

/** Creates the tables on first use (idempotent). */
export function ensureSchema(): Promise<void> {
  ready ??= db().query(SCHEMA).then(() => undefined).catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}
