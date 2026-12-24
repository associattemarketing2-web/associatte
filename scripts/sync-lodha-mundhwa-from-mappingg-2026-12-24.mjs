// One-off (24 Dec 2026): correct "Lodha Mundhwa" on associatte from the Mappingg record
// (mappingg.com/projects/lodha-mundhwa-mundhwa-7 — pin #7 + its Projects Intake record).
// Only the fields Mappingg holds are changed; images, nearby places, developer text, category and
// listing flags are kept. Every other project is untouched.
//
//   node --env-file=.env scripts/sync-lodha-mundhwa-from-mappingg-2026-12-24.mjs           (dry run)
//   node --env-file=.env scripts/sync-lodha-mundhwa-from-mappingg-2026-12-24.mjs --apply   (backup, write DB + seed file)
//   node --env-file=.env scripts/sync-lodha-mundhwa-from-mappingg-2026-12-24.mjs --revert=<backup.json>
import dns from 'node:dns';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

dns.setServers(['8.8.8.8', '1.1.1.1']); // the local resolver refuses SRV lookups
const KEY = 'data/projects.json';
const SLUG = 'lodha-mundhwa';
const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.find((a) => a.startsWith('--revert='))?.slice(9);

const SOON = '/floorplans/Comming soon.webp';
const FIX = {
  price: '₹3 Cr onwards',
  priceDetails: {
    range: '₹3 Cr onwards',
    perSqft: '1300 - 2050 sq.ft',
    configurations: [
      { type: '3 BHK', area: '1300 - 1400 sq.ft', price: '₹3 Cr', description: 'Spacious 3 BHK by Lodha' },
      { type: '3.5 BHK', area: '1500 - 1600 sq.ft', price: '₹On Request', description: '3 BHK with an extra study / utility room' },
      { type: '4 BHK', area: '2000 - 2050 sq.ft', price: '₹On Request', description: 'Large 4 BHK residences' },
    ],
  },
  floorPlans: [
    { type: '3 BHK', area: '1300 - 1400 sq.ft', image: SOON },
    { type: '3.5 BHK', area: '1500 - 1600 sq.ft', image: SOON },
    { type: '4 BHK', area: '2000 - 2050 sq.ft', image: SOON },
  ],
  bhk: ['3 BHK', '3.5 BHK', '4 BHK', 'Penthouse', 'Duplex'],
  about:
    'Lodha Mundhwa is an upcoming residential project by Lodha in Mundhwa, Pune. Spread over 12 acres, it has 3 towers of 40 floors with about 450 homes. ' +
    'It offers 3 BHK (1300 - 1400 sq.ft), 3.5 BHK (1500 - 1600 sq.ft) and 4 BHK (2000 - 2050 sq.ft) apartments, along with penthouses and duplexes. ' +
    'The 3 BHK homes start at ₹3 Cr; prices for the larger homes are on request. The launch is planned for January 2027 and possession for May 2029. ' +
    'The project is not yet RERA registered (launching soon). Expressions of interest (EOI) are open now at ₹4.50 Lacs to get the best price and inventory. ' +
    'Contact our team for the latest price list and floor plans.',
  amenities: ['Clubhouse', 'Swimming Pool', 'Gym', 'Kids Play Area', 'Jogging Track', 'Landscaped Garden', 'Indoor Games', 'Multipurpose Hall', 'Sports Court',
    'Yoga Deck', 'Senior Citizen Area', 'Pet Park', 'Amphitheatre', 'Party Lawn', 'Library', 'Mini Theatre', 'Spa / Sauna', '24x7 Security', 'CCTV',
    'Power Backup', 'EV Charging', 'Rainwater Harvesting', 'Visitor Parking', 'Covered Parking', 'Lifts', 'Fire Safety'],
  possessionDate: 'May 2029',
  reraNumber: 'Launching soon',
  mapCoords: { lat: 18.5256575, lng: 73.9226401 },
  // EMI on ₹3 Cr with 25% down: ₹2.25 Cr at 8.25% over 30 years.
  emi: { startingFrom: '₹1,69,000/month', downPayment: '25%', interestRate: '8.25%', tenure: '30 Years' },
};

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const col = client.db().collection('jsondocs');

if (REVERT) {
  const b = JSON.parse(readFileSync(REVERT, 'utf8'));
  const doc = await col.findOne({ key: KEY });
  const i = doc.data.findIndex((p) => p.slug === SLUG);
  doc.data[i] = b.before;
  await col.updateOne({ key: KEY }, { $set: { data: doc.data, updatedAt: new Date() } });
  console.log('reverted', SLUG);
  await client.close();
  process.exit(0);
}

const doc = await col.findOne({ key: KEY });
const i = doc.data.findIndex((p) => p.slug === SLUG);
if (i < 0) throw new Error(`${SLUG} not found`);
const before = doc.data[i];
const after = { ...before, ...FIX, updatedAt: new Date().toISOString() };
for (const k of Object.keys(FIX)) {
  const a = JSON.stringify(before[k]), b = JSON.stringify(FIX[k]);
  if (a !== b) console.log(`${k}:\n  was ${a?.slice(0, 160)}\n  now ${b.slice(0, 160)}`);
}
if (!APPLY) { console.log('Dry run.'); await client.close(); process.exit(0); }

const dir = path.resolve('scripts/backup');
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `lodha-mundhwa-before-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ key: KEY, before, fullDocument: doc.data }, null, 1));
doc.data[i] = after;
await col.updateOne({ key: KEY, updatedAt: doc.updatedAt }, { $set: { data: doc.data, updatedAt: new Date() } }).then((r) => {
  if (r.modifiedCount !== 1) throw new Error('projects.json changed while running — nothing written');
});
// Keep the committed seed file the same as the live record.
const seedPath = path.resolve(KEY);
const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
const j = seed.findIndex((p) => p.slug === SLUG);
if (j >= 0) { seed[j] = { ...seed[j], ...FIX }; writeFileSync(seedPath, JSON.stringify(seed, null, 2)); }
console.log('updated', SLUG, '— backup', path.relative(process.cwd(), file));
await client.close();
