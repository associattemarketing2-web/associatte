// lib/mappingg/projects.ts
//
// Mappingg projects as Associatte listings. Reads Associatte's own Postgres copy
// (lib/mappingg/sync.ts fills it) and turns each row into the same `Project`
// shape the curated listings use, so the existing /property/[slug] page, cards,
// JSON-LD and sitemaps work unchanged. Associatte edits (project_overrides) are
// applied on top; they never reach Mappingg.

import type { Project } from '@/types/project';
import matchesFile from '@/data/mappingg-matches.json';
import { db, ensureSchema, hasDatabase } from './db';
import { MAPPINGG_ORIGIN, type MappinggRow } from './sync';

/** Mappingg pins already shown through a curated Associatte page (same project). */
export const CURATED_MATCHES: Record<string, number> = (matchesFile as { matches: Record<string, number> }).matches;
const CURATED_NUMBERS = new Set(Object.values(CURATED_MATCHES));
const CURATED_BY_NUMBER = new Map(Object.entries(CURATED_MATCHES).map(([slug, n]) => [n, slug]));

// ---------- cities ----------

/** Associatte city keys for Mappingg projects: the 3 existing city pages plus the other Mappingg cities. */
export const MIRROR_CITIES: Record<string, { name: string; state: string; country?: string }> = {
  pune: { name: 'Pune', state: 'Maharashtra' },
  mumbai: { name: 'Mumbai', state: 'Maharashtra' },
  kdmc: { name: 'Kalyan-Dombivli', state: 'Maharashtra' },
  thane: { name: 'Thane', state: 'Maharashtra' },
  'navi-mumbai': { name: 'Navi Mumbai', state: 'Maharashtra' },
  nashik: { name: 'Nashik', state: 'Maharashtra' },
  bengaluru: { name: 'Bengaluru', state: 'Karnataka' },
  hyderabad: { name: 'Hyderabad', state: 'Telangana' },
  gurugram: { name: 'Gurugram', state: 'Haryana' },
  noida: { name: 'Noida', state: 'Uttar Pradesh' },
  'delhi-ncr': { name: 'Delhi NCR', state: 'Delhi' },
  dubai: { name: 'Dubai', state: 'Dubai', country: 'AE' },
};

// Same boxes as Mappingg (lib/seo/city.ts), split further into Associatte's city pages.
const BOXES: [string, number, number, number, number][] = [
  ['pune', 18.2, 19.0, 73.4, 74.4],
  ['mumbai', 18.85, 19.6, 72.7, 73.4],
  ['nashik', 19.8, 20.3, 73.5, 74.1],
  ['hyderabad', 17.2, 17.7, 78.2, 78.8],
  ['bengaluru', 12.7, 13.4, 77.3, 77.9],
  ['delhi-ncr', 28.3, 28.95, 76.8, 77.6],
  ['dubai', 24.7, 25.5, 54.9, 55.7],
];

export function mirrorCityKey(location: string, lat: number, lng: number): string {
  const text = location.toLowerCase();
  const box = Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? BOXES.find(([, a, b, c, d]) => lat >= a && lat <= b && lng >= c && lng <= d)?.[0] : undefined;
  let key = box || '';
  if (!key) {
    if (/beng[ae]luru|bangalore/.test(text)) key = 'bengaluru';
    else if (/hyderabad/.test(text)) key = 'hyderabad';
    else if (/gurugram|gurgaon/.test(text)) key = 'gurugram';
    else if (/noida/.test(text)) key = 'noida';
    else if (/delhi/.test(text)) key = 'delhi-ncr';
    else if (/dubai/.test(text)) key = 'dubai';
    else if (/nashik/.test(text)) key = 'nashik';
    else if (/mumbai|thane|kalyan|dombiv|palava|navi/.test(text)) key = 'mumbai';
    else key = 'pune';
  }
  if (key === 'mumbai') {
    if (/kalyan|dombiv|palava|manpada|kdmc|shil road|titwala|ambernath|badlapur/.test(text)) return 'kdmc';
    if (/navi\s*mumbai|vashi|nerul|kharghar|airoli|juinagar|panvel|belapur|ghansoli|ulwe|taloja|seawoods|sanpada/.test(text)) return 'navi-mumbai';
    if (/thane|ghodbunder|kasarvadavali|kasarwadavli|panchpakhadi|majiwada|balkum|kolshet|bhayandarpada|teen hath/.test(text)) return 'thane';
  }
  if (key === 'delhi-ncr') {
    if (/gurugram|gurgaon|sector\s*\d+.*gur|dwarka expressway/.test(text) || (lng < 77.15 && lat < 28.55)) return 'gurugram';
    if (/noida|greater noida|yamuna/.test(text) || lng > 77.3) return 'noida';
  }
  return key;
}

// ---------- conversion ----------

type Quick = {
  href?: string; title?: string; locality?: string; city?: string; developer?: string; price?: string; bhk?: string; config?: string;
  area?: string; status?: string; possession?: string; rera?: string; image?: string; lat?: number; lng?: number; type?: string;
  usp?: string; about?: string; logo?: string; photos?: string[]; video?: string; floorPlans?: string[];
  facts?: { k: string; v: string }[]; configs?: string[]; units?: { config: string; area: string; price: string }[]; highlights?: string[];
  green?: string; residential?: boolean;
};

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const abs = (u?: string) => {
  const s = clean(u);
  if (!s) return '';
  if (/^https:\/\//.test(s)) return s;
  return s.startsWith('/') ? `${MAPPINGG_ORIGIN}${s}` : '';
};
const sized = (u: string, w: number) => (u && /\/api\/media\//.test(u) && !/[?&]w=/.test(u) ? `${u}${u.includes('?') ? '&' : '?'}w=${w}` : u);
const sqft = (s: string) => clean(s).replace(/,/g, '').replace(/\s*[–—]\s*/g, ' - ').replace(/\s*sq\.?\s*ft\.?/i, ' sq.ft');
const rupee = (s: string) => { const t = clean(s); return !t || /request/i.test(t) ? '₹On Request' : /^₹/.test(t) ? t.replace(/^₹\s*/, '₹') : `₹${t}`; };
const visible = (row: MappinggRow, field: string) => !row.field_visibility || row.field_visibility[field] !== false;

const STATUS: Record<string, string> = {
  upcoming: 'upcoming', 'new launch': 'newly launched', newlaunch: 'newly launched', ongoing: 'under-construction', construction: 'under-construction',
  'under construction': 'under-construction', ready: 'ready-to-move', 'ready to move': 'ready-to-move', completed: 'ready-to-move', sold: 'sold-out',
};

/**
 * True when an uploaded "photo" is really the developer's logo (file named "logo…" or after
 * the developer) — same rule as mappingg.com (lib/seo/project-media.ts). Never used as a photo.
 */
function looksLikeLogo(url: string, developer?: string): boolean {
  const [head, query = ''] = url.split('?');
  const stored = /(?:^|&)path=([^&]*)/.exec(query)?.[1];
  let file = (stored ? decodeURIComponent(stored) : head).split('/').pop() || '';
  try { file = decodeURIComponent(file); } catch { /* keep */ }
  const base = file.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/^[0-9a-f]{6,}[-_]/, '').replace(/[^a-z0-9]+/g, '');
  if (!base) return false;
  if (/logo/.test(base)) return true;
  const dev = (developer || '').toLowerCase().replace(/\b(group|realty|properties|developers?|builders?|infra\w*|pvt|ltd|limited|llp)\b/g, '').replace(/[^a-z0-9]+/g, '');
  return !!dev && (base === dev || (dev.startsWith(base) && base.length >= 4));
}

function listJoin(xs: string[]): string {
  if (xs.length <= 1) return xs[0] || '';
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** Associatte's own overview text, built only from the project's facts. */
function overview(name: string, dev: string, area: string, city: string, status: string, type: string, q: Quick, price: string, possession: string, rera: string): string {
  const where = [area, city].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
  const s: string[] = [];
  s.push(`${name} is ${status ? `a${/^[aeiou]/i.test(status) ? 'n' : ''} ${status} ` : 'a '}${type ? `${type.toLowerCase()} ` : ''}project${dev ? ` by ${dev}` : ''}${where ? ` in ${where}` : ''}.`);
  const configs = (q.configs || []).filter(Boolean);
  const homesOnly = configs.every((c) => /bhk|penthouse|duplex|villa|studio|apartment|flat/i.test(c));
  if (configs.length) s.push(`It offers ${listJoin(configs)}${homesOnly ? ' homes' : ' options'}${q.area ? `, with sizes of ${sqft(q.area)}` : ''}.`);
  if (price && !/request/i.test(price)) {
    const p = price.replace(/\s*onwards/i, '');
    s.push(/\d\s*(cr|l|lac|lakh)?\s*[–-]\s*₹?\s*\d/i.test(p) ? `Prices range from ${p.replace(/\s*[–-]\s*/, ' to ')}.` : `Prices start at ${p}.`);
  }
  const fact = (k: string) => q.facts?.find((f) => f.k === k)?.v?.toLowerCase();
  const size = [fact('Land parcel') && `${fact('Land parcel')} of land`, fact('No. of towers'), fact('No. of floors') && `up to ${fact('No. of floors')}`, fact('Total units') && `about ${fact('Total units')}`].filter((x): x is string => !!x);
  if (size.length) s.push(`The project has ${listJoin(size)}.`);
  if (possession) s.push(/^\w{3,9}\s+\d{4}$/.test(possession) ? `Possession is expected in ${possession}.` : `Possession: ${possession}.`);
  if (rera) s.push(`RERA registration: ${rera}.`);
  if (q.green) s.push(`Green certification: ${q.green}.`);
  s.push('Contact Associatte for the latest price list, floor plans and a site visit.');
  return s.join(' ');
}

export function toProject(r: { number: number; slug: string; row: MappinggRow; quick: Quick | null; first_seen_at?: Date; override?: Record<string, unknown> | null }): Project {
  const row = r.row;
  const q: Quick = r.quick || {};
  const name = clean(q.title || row.title) || `Project ${r.number}`;
  const lat = Number(q.lat ?? row.lat), lng = Number(q.lng ?? row.lng);
  const location = clean(row.location);
  const key = mirrorCityKey(location, lat, lng);
  const city = MIRROR_CITIES[key];
  const area = clean(q.locality || location.split(',')[0]);
  const dev = clean(q.developer ?? (visible(row, 'developer') ? row.developer : ''));
  const price = rupee(q.price ?? (visible(row, 'price') ? row.price || '' : ''));
  const possession = clean(q.possession ?? (visible(row, 'possession') ? row.possession_timeline : ''));
  const reraRaw = clean(q.rera ?? (visible(row, 'rera') ? row.rera_number : ''));
  const rera = /\d{6,}/.test(reraRaw) ? reraRaw : /launch/i.test(reraRaw) ? 'Launching soon' : '';
  const statusRaw = clean(q.status || row.status).toLowerCase();
  const status = STATUS[statusRaw] || '';
  const typeRaw = clean(q.type || row.type);
  const category = /plot|land/i.test(typeRaw) ? 'plots' : /commercial|office|retail|shop/i.test(typeRaw) ? 'commercial' : 'residential';

  const photos = (q.photos || []).map(abs).filter((u) => u && !looksLikeLogo(u, dev));
  const logo = abs(q.image || row.image);
  const units = (q.units || []).filter((u) => clean(u.config));
  const configurations = units.length
    ? units.map((u) => ({ type: clean(u.config).replace(/bhk/i, 'BHK'), area: u.area ? sqft(u.area) : 'On Request', price: rupee(u.price) }))
    : (q.configs || []).map((c) => ({ type: clean(c), area: (q.configs || []).length === 1 && q.area ? sqft(q.area) : 'On Request', price: '₹On Request' }));
  const floorPlans = (q.floorPlans || []).map(abs).filter(Boolean).map((image, i) => ({ type: `Floor plan ${i + 1}`, area: '', image }));

  const own = overview(name, dev, area, city.name, status.replace(/-/g, ' '), category === 'residential' ? 'residential' : category === 'plots' ? 'plotted' : 'commercial', q, price, possession, rera);
  const theirs = clean(q.about || (visible(row, 'description') ? row.description : '')).replace(/\s*\(\s*\)/g, '');

  const project: Project = {
    slug: r.slug,
    name,
    location: key,
    fullLocation: { area, city: city.name, state: city.state },
    price,
    priceDetails: { range: price, perSqft: q.area ? sqft(q.area) : '', configurations },
    bhk: q.configs && q.configs.length ? q.configs : undefined,
    developer: dev ? { name: dev } : undefined,
    developerLogo: abs(q.logo) || undefined,
    image: sized(photos[0] || logo, 1000),
    gallery: photos.slice(1, 10).map((u) => sized(u, 1200)),
    floorPlans,
    mapCoords: Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : undefined,
    about: theirs && theirs.length > 40 ? `${own}\n\n${theirs}` : own,
    amenities: [],
    highlights: (q.highlights || []).filter(Boolean),
    possessionDate: possession || undefined,
    reraNumber: rera || undefined,
    category,
    soldOut: statusRaw === 'sold',
    isNewLaunch: ['upcoming', 'new launch', 'newlaunch'].includes(statusRaw),
    videoUrl: clean(q.video || row.youtube_video_url) || undefined,
    status: 'published',
    source: 'mappingg',
    mappinggNumber: r.number,
    mappinggUrl: q.href ? `${MAPPINGG_ORIGIN}${q.href}` : undefined,
    createdAt: row.created_at || r.first_seen_at?.toISOString(),
    updatedAt: row.updated_at,
  };
  // Associatte's own edits win (stored in Associatte's database only).
  return r.override ? ({ ...project, ...r.override, slug: project.slug, source: 'mappingg' } as Project) : project;
}

// ---------- reads (memoised briefly; pages are ISR-cached on top) ----------

let cache: { at: number; list: Project[]; aliases: Map<string, string> } | null = null;
const TTL_MS = 60_000;

async function load() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache;
  if (!hasDatabase()) return (cache = { at: Date.now(), list: [], aliases: new Map() });
  await ensureSchema();
  const { rows } = await db().query<{ number: number; slug: string; old_slugs: string[]; row: MappinggRow; quick: Quick | null; first_seen_at: Date; override: Record<string, unknown> | null }>(
    `SELECT m.number, m.slug, m.old_slugs, m.row, m.quick, m.first_seen_at, o.data AS override
       FROM mappingg_projects m LEFT JOIN project_overrides o ON o.number = m.number
      WHERE m.removed_at IS NULL
      ORDER BY m.source_updated_at DESC NULLS LAST`,
  );
  const aliases = new Map<string, string>();
  const list: Project[] = [];
  for (const r of rows) {
    const curated = CURATED_BY_NUMBER.get(r.number);
    if (curated) {
      // Same project already has a curated Associatte page: its Mappingg URL leads there.
      aliases.set(r.slug, curated);
      for (const s of r.old_slugs || []) aliases.set(s, curated);
      continue;
    }
    if (r.override && (r.override as { hidden?: boolean }).hidden) continue;
    for (const s of r.old_slugs || []) aliases.set(s, r.slug);
    list.push(toProject(r));
  }
  return (cache = { at: Date.now(), list, aliases });
}

/** Every live Mappingg project not already shown through a curated page. Empty on any database error. */
export async function getMirrorProjects(): Promise<Project[]> {
  try {
    return (await load()).list;
  } catch (e) {
    console.error('[mappingg] mirror read failed:', (e as Error)?.message || e);
    return [];
  }
}

/** The current slug for an old Mappingg slug (renamed project, or one with a curated page). */
export async function mirrorAlias(slug: string): Promise<string | null> {
  try {
    return (await load()).aliases.get(slug) || null;
  } catch {
    return null;
  }
}

export const isCuratedMatch = (n: number) => CURATED_NUMBERS.has(n);
