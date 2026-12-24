import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { HUB_CITY_KEYS, byLocality, cityListings, hubCityName, toCard } from '@/lib/seo/city-hubs';
import { CITY_PAGES } from '@/lib/seo/listings';
import { getSeoOverride, keywordsToArray } from '@/lib/seo-store';
import { JsonLd, breadcrumbJsonLd } from '@/lib/seo/jsonld';
import { SITE_NAME, absoluteUrl, canonicalUrl, clampText } from '@/lib/seo/site';

export const revalidate = 300;
export const dynamicParams = false;

export function generateStaticParams() {
  return HUB_CITY_KEYS.map((city) => ({ city }));
}

type Params = { params: Promise<{ city: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { city } = await params;
  const list = await cityListings(city);
  const name = hubCityName(city);
  const path = `/new-projects/${city}`;
  if (!list.length) return { title: `New projects in ${name}`, robots: { index: false, follow: true }, alternates: { canonical: path } };
  const areas = byLocality(list).slice(0, 5).map((g) => g.area);
  const override = await getSeoOverride(path);
  const title = override?.title?.trim() || `New Projects in ${name} (${list.length}) – Prices, RERA & Possession`;
  const description =
    override?.description?.trim() ||
    clampText(`${list.length} new residential and commercial projects in ${name}${areas.length ? `, including ${areas.join(', ')}` : ''}. Compare prices, configurations, RERA numbers and possession dates.`, 160);
  const keywords = keywordsToArray(override?.keywords);
  const image = absoluteUrl(list.find((p) => p.image)?.image);
  return {
    title: { absolute: `${title} | Associatte` },
    description,
    ...(keywords ? { keywords } : {}),
    alternates: { canonical: path },
    openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_IN', url: path, title, description, images: image ? [{ url: image }] : undefined },
    twitter: { card: 'summary_large_image', title, description, images: image ? [image] : undefined },
  };
}

export default async function CityHub({ params }: Params) {
  const { city } = await params;
  const list = await cityListings(city);
  if (!list.length) notFound();
  // Pune / Mumbai / KDMC also keep their main page at /locations/<city>; this page lists every project.
  const name = hubCityName(city);
  const groups = byLocality(list);
  const path = `/new-projects/${city}`;
  const itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `New projects in ${name}`,
    numberOfItems: list.length,
    itemListElement: list.slice(0, 100).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: canonicalUrl(`/property/${p.slug}`), name: p.name })),
  };

  return (
    <main className="min-h-screen bg-gray-50">
      <JsonLd data={[breadcrumbJsonLd([{ name: 'New projects', path: '/new-projects' }, { name: name, path }]), itemList]} />
      <section className="bg-gradient-to-br from-[#101C2E] via-[#0a2a2b] to-[#005E60] text-white">
        <div className="max-w-7xl mx-auto px-4 py-10">
          <nav className="text-sm text-white/70 mb-3" aria-label="Breadcrumb">
            <Link href="/" className="hover:text-[#F8C21C]">Home</Link> <span aria-hidden="true">›</span>{' '}
            <Link href="/new-projects" className="hover:text-[#F8C21C]">New projects</Link> <span aria-hidden="true">›</span>{' '}
            <span aria-current="page">{name}</span>
          </nav>
          <h1 className="text-3xl md:text-4xl font-bold">New projects in {name}</h1>
          <p className="mt-3 max-w-3xl text-white/80">
            {list.length.toLocaleString('en-IN')} projects across {groups.length} area{groups.length === 1 ? '' : 's'} of {name}. Each project page has its price, configurations, RERA number, possession date and location.
          </p>
          {CITY_PAGES[city] && (
            <Link href={`/locations/${city}`} className="mt-4 inline-block text-sm font-semibold text-[#F8C21C] hover:underline">
              Explore {CITY_PAGES[city].name} — map, filters and featured projects →
            </Link>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            {groups.slice(0, 24).map((g) => (
              <a key={g.area} href={`#${encodeURIComponent(g.area.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}`} className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-sm">
                {g.area} ({g.items.length})
              </a>
            ))}
          </div>
        </div>
      </section>

      <div className="max-w-7xl mx-auto px-4 py-10 space-y-10">
        {groups.map((g) => (
          <section key={g.area} id={g.area.toLowerCase().replace(/[^a-z0-9]+/g, '-')} className="scroll-mt-24">
            <h2 className="text-2xl font-bold text-gray-900 mb-4">
              Projects in {g.area}{g.area !== name ? `, ${name}` : ''} <span className="text-gray-500 text-lg font-medium">({g.items.length})</span>
            </h2>
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {g.items.map((p) => {
                const c = toCard(p);
                return (
                  <li key={c.slug}>
                    <Link href={c.path} className="flex gap-4 bg-white rounded-2xl border border-gray-200 shadow-sm p-4 hover:border-[#005E60] hover:shadow-md transition h-full">
                      {c.image ? (
                        // eslint-disable-next-line @next/next/no-img-element -- remote listing image, lazy
                        <img src={c.image} alt="" width={88} height={88} loading="lazy" decoding="async" className="w-22 h-22 flex-shrink-0 rounded-xl object-contain bg-gray-50 border border-gray-100" style={{ width: 88, height: 88 }} />
                      ) : null}
                      <div className="min-w-0">
                        <h3 className="font-bold text-gray-900 leading-snug">{c.name}</h3>
                        <p className="text-sm text-gray-600 truncate">{[c.area, c.developer].filter(Boolean).join(' · ')}</p>
                        {c.bhk && <p className="text-sm text-gray-700 mt-1">{c.bhk}</p>}
                        <p className="text-sm font-semibold text-[#005E60] mt-1">{c.price}</p>
                        {(c.possession || c.status) && <p className="text-xs text-gray-500 mt-1">{[c.status, c.possession && `Possession ${c.possession}`].filter(Boolean).join(' · ')}</p>}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
