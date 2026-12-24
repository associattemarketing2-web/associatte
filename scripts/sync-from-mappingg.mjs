// Keep associatte's project data the same as Mappingg's (mappingg.com is the source of truth).
//
// Reads ONLY Mappingg's public endpoints (/api/db pins select, /api/project-quickview) — nothing is
// ever written to Mappingg. Writes associatte's live projects (MongoDB jsondocs "data/projects.json")
// and the committed seed file data/projects.json.
//
//   node --env-file=.env scripts/sync-from-mappingg.mjs            dry run: prints every change
//   node --env-file=.env scripts/sync-from-mappingg.mjs --apply    backup, then write
//   node --env-file=.env scripts/sync-from-mappingg.mjs --revert=scripts/backup/<file>.json
//
// Only projects listed in MATCH are touched (associatte slug → Mappingg pin number, checked by RERA
// number or a unique project name). A field is changed only when Mappingg has a real value for it;
// photos, gallery, master plan, nearby places, developer text, category and listing flags are kept.
import dns from 'node:dns';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

dns.setServers(['8.8.8.8', '1.1.1.1']); // the local resolver refuses MongoDB SRV lookups
const SITE = 'https://www.mappingg.com';
const KEY = 'data/projects.json';
const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.find((a) => a.startsWith('--revert='))?.slice(9);
const SOON = '/floorplans/Comming soon.webp';

export const MATCH = {
  'mantra-one-residency': 2, // RERA P52100066482
  'mantra-mayfair': 28, // P52100079211
  'mantra-meridian': 200, // P52100045688
  'mantra-milange': 21, // P52100079582
  'lodha-mundhwa': 7, // same name + locality (not registered yet)
  'birla-punya': 692, // P52100079533
  'birla-evem': 698, // PR1261012500295
  'jhamtani-ace-abundance': 17, // PR1260002500852
  'kumar-prism': 10, // same name + developer
  'panchshil-57avenue': 15, // PR1260002503013
  'tribeca-trump-tower': 24, // P52100066551 (Trump World Center)
  'magarpatta-city-nova-residency': 25, // P52100055577
  'magarpatta-city-rvc-flamingo': 111, // PR1260002600177 (Flamingo Park)
  'sai-world-one': 126, // same name + developer
  'sai-world-empire': 132, // P51700002446
  'sai-world-dreams': 124, // P51700035191
  'today-nova-vista-nerul': 949, // same name + locality
  'lodha-opulis': 121, // P51700079035
};

// ---------- Mappingg (read-only) ----------
async function getJson(url) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (r.ok) return r.json();
    if (i >= 3) throw new Error(`${r.status} ${url}`);
    await new Promise((s) => setTimeout(s, 2000 * (i + 1)));
  }
}
async function mappinggPin(number) {
  const op = { table: 'pins', action: 'select', columns: 'id,number,lat,lng,title,price,description,sqft,configuration,possession_timeline,launch_date,location,developer,rera_number,field_visibility', filters: [{ op: 'eq', col: 'number', val: number }], single: true };
  const res = await getJson(`${SITE}/api/db?op=${encodeURIComponent(JSON.stringify(op))}`);
  return res.data;
}
const quickView = (number) => getJson(`${SITE}/api/project-quickview?n=${number}`);

// ---------- field builders ----------
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const on = (pin, f) => !pin.field_visibility || pin.field_visibility[f] !== false;
const price = (s) => clean(s).replace(/^₹\s*/, '₹');
const sqft = (s) => clean(s).replace(/,/g, '').replace(/\s*[–—]\s*/g, ' - ').replace(/\s*sq\.?\s*ft\.?/i, ' sq.ft');
const rupee = (s) => { const t = clean(s); return !t || /request/i.test(t) ? '₹On Request' : /^₹/.test(t) ? price(t) : `₹${t}`; };

function rera(raw) {
  const t = clean(raw);
  if (!t) return '';
  if (/launch/i.test(t)) return 'Launching soon';
  const ids = t.match(/\b(P[A-Z]?\d{6,}|PR\d{6,}|PM\d{6,}|PP\d{6,})/g);
  return ids ? [...new Set(ids)].join(' | ') : '';
}

/** Starting price in lakh, from "₹ 2.65 Cr onwards" / "₹ 73.62 L onwards" / "₹ 1.51 – 1.91 Cr". */
function lakh(s) {
  const t = clean(s).toLowerCase();
  const m = /(\d+(?:\.\d+)?)\s*(?:[–-]\s*\d+(?:\.\d+)?\s*)?(cr|crore|l|lac|lacs|lakh)/.exec(t);
  if (!m) return null;
  return /^c/.test(m[2]) ? +m[1] * 100 : +m[1];
}
function emiFrom(startLakh, emi) {
  const down = parseFloat(emi?.downPayment) || 25, rate = parseFloat(emi?.interestRate) || 8.5, years = parseFloat(emi?.tenure) || 30;
  const P = startLakh * 100000 * (1 - down / 100), r = rate / 1200, n = years * 12;
  const v = Math.round((P * r * (1 + r) ** n) / ((1 + r) ** n - 1) / 500) * 500;
  return { ...emi, startingFrom: `₹${v.toLocaleString('en-IN')}/month`, downPayment: `${down}%`, interestRate: `${rate}%`, tenure: `${years} Years` };
}

function buildFix(project, pin, qv) {
  const fix = {};
  if (on(pin, 'price') && clean(pin.price)) {
    fix.price = price(pin.price);
    fix.priceDetails = { ...(project.priceDetails || {}), range: price(pin.price) };
  }
  if (on(pin, 'configuration')) {
    const area = clean(qv.area || pin.sqft);
    if (area && /\d/.test(area)) (fix.priceDetails ||= { ...(project.priceDetails || {}) }).perSqft = sqft(area);
    // Unit table: the intake's unit rows, else the project's configurations.
    const oldCfg = project.priceDetails?.configurations || [];
    const desc = (type) => oldCfg.find((c) => clean(c.type).toLowerCase() === type.toLowerCase())?.description || '';
    const rows = (qv.units || []).length
      ? qv.units.map((u) => ({ type: clean(u.config).replace(/bhk/i, 'BHK'), area: u.area ? sqft(u.area) : 'On Request', price: rupee(u.price) }))
      : (qv.configs || []).map((c) => ({ type: clean(c), area: (qv.configs.length === 1 && area) ? sqft(area) : 'On Request', price: '₹On Request' }));
    if (rows.length) {
      (fix.priceDetails ||= { ...(project.priceDetails || {}) }).configurations = rows.map((r) => ({ ...r, description: desc(r.type) }));
      const oldPlans = project.floorPlans || [];
      fix.floorPlans = rows.map((r) => ({ type: r.type, area: r.area, image: oldPlans.find((f) => clean(f.type).toLowerCase() === r.type.toLowerCase())?.image || SOON }));
      fix.bhk = (qv.configs || []).length ? qv.configs : rows.map((r) => r.type);
    }
  }
  if (on(pin, 'possession') && clean(qv.possession)) fix.possessionDate = clean(qv.possession);
  if (on(pin, 'rera')) { const r = rera(pin.rera_number); if (r) fix.reraNumber = r; }
  if (Number.isFinite(+pin.lat) && Number.isFinite(+pin.lng) && +pin.lat) fix.mapCoords = { lat: +(+pin.lat).toFixed(7), lng: +(+pin.lng).toFixed(7) };
  // fullLocation is kept: Mappingg's locality is often the taluka ("Haveli", "Pune City").
  const about = clean(pin.description || qv.about).replace(/\s*\(\s*\)/g, '');
  if (about.length >= 80) fix.about = about;
  const l = fix.price ? lakh(fix.price) : null;
  if (l && project.emi) fix.emi = emiFrom(l, project.emi);
  return fix;
}

// ---------- associatte ----------
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const col = client.db().collection('jsondocs');

if (REVERT) {
  const b = JSON.parse(readFileSync(REVERT, 'utf8'));
  const doc = await col.findOne({ key: KEY });
  for (const [slug, before] of Object.entries(b.before)) {
    const i = doc.data.findIndex((p) => p.slug === slug);
    if (i >= 0) doc.data[i] = before;
  }
  await col.updateOne({ key: KEY }, { $set: { data: doc.data, updatedAt: new Date() } });
  console.log('reverted', Object.keys(b.before).length, 'projects');
  await client.close();
  process.exit(0);
}

const doc = await col.findOne({ key: KEY });
const before = {};
let changed = 0;
for (const [slug, number] of Object.entries(MATCH)) {
  const i = doc.data.findIndex((p) => p.slug === slug);
  if (i < 0) { console.log(`- ${slug}: not on associatte`); continue; }
  const project = doc.data[i];
  const [pin, qv] = await Promise.all([mappinggPin(number), quickView(number)]);
  if (!pin) { console.log(`- ${slug}: Mappingg #${number} not public`); continue; }
  const fix = buildFix(project, pin, qv);
  const diffs = Object.keys(fix).filter((k) => JSON.stringify(project[k]) !== JSON.stringify(fix[k]));
  if (!diffs.length) { console.log(`= ${slug} ↔ #${number} ${pin.title}: already the same`); continue; }
  console.log(`\n* ${slug} ↔ Mappingg #${number} ${pin.title}`);
  for (const k of diffs) console.log(`   ${k}:\n     was ${JSON.stringify(project[k])?.slice(0, 220)}\n     now ${JSON.stringify(fix[k]).slice(0, 220)}`);
  before[slug] = project;
  doc.data[i] = { ...project, ...Object.fromEntries(diffs.map((k) => [k, fix[k]])), updatedAt: new Date().toISOString() };
  changed++;
}
console.log(`\n${changed} project(s) to update.`);
if (!APPLY || !changed) { if (!APPLY) console.log('Dry run — nothing written.'); await client.close(); process.exit(0); }

const dir = path.resolve('scripts/backup');
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `sync-from-mappingg-before-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ key: KEY, before }, null, 1));
const r = await col.updateOne({ key: KEY, updatedAt: doc.updatedAt }, { $set: { data: doc.data, updatedAt: new Date() } });
if (r.modifiedCount !== 1) throw new Error('projects changed on associatte while syncing — nothing written, run again');
// Same records in the committed seed file.
const seed = JSON.parse(readFileSync(path.resolve(KEY), 'utf8'));
for (const slug of Object.keys(before)) {
  const j = seed.findIndex((p) => p.slug === slug);
  const live = doc.data.find((p) => p.slug === slug);
  if (j >= 0 && live) { const { _id, updatedAt, ...rest } = live; seed[j] = { ...seed[j], ...rest }; }
}
writeFileSync(path.resolve(KEY), JSON.stringify(seed, null, 2));
console.log(`updated ${changed}; backup ${path.relative(process.cwd(), file)}`);
await client.close();
