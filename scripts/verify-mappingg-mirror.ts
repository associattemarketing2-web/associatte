// Checks that every Mappingg project shows on Associatte with the same data.
// Read-only on both sides: one request for Mappingg's public project list, plus
// Associatte's own database. Run:
//   npx tsx --env-file=.env --tsconfig tsconfig.json scripts/verify-mappingg-mirror.ts
import { getAllListings } from '@/lib/seo/listings';
import { CURATED_MATCHES, getMirrorProjects } from '@/lib/mappingg/projects';
import { isPropertyProject, MAPPINGG_ORIGIN, type MappinggRow } from '@/lib/mappingg/sync';
import { db } from '@/lib/mappingg/db';

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const money = (v: unknown) => { const t = clean(v).replace(/^₹\s*/, '₹').toLowerCase(); return !t || /request/.test(t) ? 'on request' : t; };

(async () => {
  const op = { table: 'pins', action: 'select', columns: 'id,number,title,type,price,configuration,status,location,lat,lng,possession_timeline,rera_number,field_visibility,updated_at' };
  const live: MappinggRow[] = (await (await fetch(`${MAPPINGG_ORIGIN}/api/db?op=${encodeURIComponent(JSON.stringify(op))}`)).json()).data;
  const projects = live.filter(isPropertyProject);
  const mirror = await getMirrorProjects();
  const byNumber = new Map(mirror.map((p) => [Number(p.mappinggNumber), p]));
  const curated = new Set(Object.values(CURATED_MATCHES));
  const all = await getAllListings();
  const { rows } = await db().query<{ number: number; row_version: string; quick_version: string | null; quick: { price?: string; possession?: string; rera?: string } | null }>(
    'SELECT number, row_version, quick_version, quick FROM mappingg_projects WHERE removed_at IS NULL',
  );
  const stored = new Map(rows.map((r) => [r.number, r]));

  const problems: string[] = [];
  let ok = 0;
  for (const r of projects) {
    const n = Number(r.number);
    if (curated.has(n)) { ok++; continue; } // shown through its curated Associatte page
    const p = byNumber.get(n);
    const s = stored.get(n);
    if (!p || !s) { problems.push(`#${n} ${r.title}: missing on Associatte`); continue; }
    const issues: string[] = [];
    // Mappingg shows names title-cased ("SHRAVANEE ICON" → "Shravanee Icon"), so compare without case.
    if (clean(p.name).toLowerCase() !== clean(r.title).toLowerCase()) issues.push(`name "${p.name}" ≠ "${r.title}"`);
    const pv = !r.field_visibility || r.field_visibility.price !== false;
    if (pv && money(p.price) !== money(s.quick?.price ?? r.price)) issues.push(`price "${p.price}" ≠ "${s.quick?.price ?? r.price}"`);
    if (Math.abs(Number(p.mapCoords?.lat) - Number(r.lat)) > 1e-6 || Math.abs(Number(p.mapCoords?.lng) - Number(r.lng)) > 1e-6) issues.push('map position differs');
    if (s.quick && clean(p.possessionDate) !== clean(s.quick.possession)) issues.push(`possession "${p.possessionDate}" ≠ "${s.quick.possession}"`);
    if (s.quick_version !== s.row_version) issues.push('details not refreshed since the last Mappingg edit (next sync)');
    if (!all.some((l) => l.slug === p.slug)) issues.push('not in the public listings');
    if (issues.length) problems.push(`#${n} ${r.title}: ${issues.join('; ')}`);
    else ok++;
  }
  const extra = mirror.filter((p) => !projects.some((r) => Number(r.number) === Number(p.mappinggNumber)));
  console.log(`Mappingg projects: ${projects.length} | on Associatte and matching: ${ok} | problems: ${problems.length} | on Associatte but no longer on Mappingg: ${extra.length}`);
  for (const line of problems.slice(0, 60)) console.log(' -', line);
  for (const p of extra.slice(0, 20)) console.log(' - extra:', p.mappinggNumber, p.name);
  process.exit(problems.length || extra.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
