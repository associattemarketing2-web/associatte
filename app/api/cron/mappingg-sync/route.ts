// GET /api/cron/mappingg-sync — Vercel cron (vercel.json): copy new / changed Mappingg
// projects into Associatte's database, then refresh the pages that show them.
// Only callable with the cron secret (Vercel sends "Authorization: Bearer $CRON_SECRET").
// Mappingg is only read, over its public API.

import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { syncFromMappingg } from '@/lib/mappingg/sync';
import { hasDatabase } from '@/lib/mappingg/db';
import { revalidateMirror } from '@/lib/seo/revalidate';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get('authorization') || '');
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: 'DATABASE_URL is not set' }, { status: 503 });
  try {
    const result = await syncFromMappingg({ maxDetails: 40 });
    if (result.added || result.updated || result.removed || result.details) revalidateMirror();
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message || e) }, { status: 500 });
  }
}
