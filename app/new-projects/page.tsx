import type { Metadata } from 'next';
import Link from 'next/link';
import { citiesWithCounts } from '@/lib/seo/city-hubs';
import { JsonLd, breadcrumbJsonLd } from '@/lib/seo/jsonld';
import { SITE_NAME } from '@/lib/seo/site';

export const revalidate = 300;

const title = 'New Residential & Commercial Projects by City';
const description = 'Browse new launch, under-construction and ready-to-move projects across Pune, Mumbai, Thane, Navi Mumbai, Kalyan-Dombivli, Bengaluru, Hyderabad and NCR — with prices, configurations, RERA numbers and possession dates.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/new-projects' },
  openGraph: { type: 'website', siteName: SITE_NAME, locale: 'en_IN', url: '/new-projects', title, description },
};

export default async function NewProjectsIndex() {
  const cities = await citiesWithCounts();
  const total = cities.reduce((n, c) => n + c.count, 0);
  return (
    <main className="min-h-screen bg-gray-50">
      <JsonLd data={breadcrumbJsonLd([{ name: 'New projects', path: '/new-projects' }])} />
      <section className="bg-gradient-to-br from-[#101C2E] via-[#0a2a2b] to-[#005E60] text-white">
        <div className="max-w-7xl mx-auto px-4 py-12">
          <nav className="text-sm text-white/70 mb-3" aria-label="Breadcrumb">
            <Link href="/" className="hover:text-[#F8C21C]">Home</Link> <span aria-hidden="true">›</span> <span aria-current="page">New projects</span>
          </nav>
          <h1 className="text-3xl md:text-4xl font-bold">New projects by city</h1>
          <p className="mt-3 max-w-2xl text-white/80">
            {total.toLocaleString('en-IN')} projects with their prices, configurations, RERA numbers and possession dates. Pick a city to see every project, area by area.
          </p>
        </div>
      </section>
      <section className="max-w-7xl mx-auto px-4 py-10">
        <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {cities.map((c) => (
            <li key={c.key}>
              <Link
                href={`/new-projects/${c.key}`}
                className="block bg-white rounded-2xl border border-gray-200 shadow-sm p-6 hover:border-[#005E60] hover:shadow-md transition"
              >
                <h2 className="text-xl font-bold text-gray-900">New projects in {c.name}</h2>
                <p className="mt-1 text-gray-600">{c.count.toLocaleString('en-IN')} project{c.count === 1 ? '' : 's'}</p>
                <span className="mt-3 inline-block text-sm font-semibold text-[#005E60]">See all →</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
