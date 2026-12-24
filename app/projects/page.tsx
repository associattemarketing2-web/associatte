import type { Metadata } from 'next';
import ProjectCard from '@/components/builder-page/ProjectCard';
import { getAllProjects, getSiteConfig } from '@/lib/data-store';
import { isPubliclyVisible } from '@/lib/visibility';
import {
  projectTypesOf, typeIdsOf, getProjectType, countByType, typeLabel,
} from '@/lib/categories';
import { matchesSearch } from '@/lib/search';
import { pageMetadata } from '@/lib/seo-pages';
import { getMirrorProjects, MIRROR_CITIES } from '@/lib/mappingg/projects';
import type { Project, ProjectConfiguration, ProjectFloorPlan, ProjectNearbyPlace } from '@/types/project';

type NormalizedDeveloper = { name: string; established?: string; projectsCount?: number; description?: string };

type NormalizedProject = Project & {
  developer: NormalizedDeveloper;
  soldOut: boolean;
  amenities: string[];
  floorPlans: ProjectFloorPlan[];
  nearbyPlaces: ProjectNearbyPlace[];
  emi: NonNullable<Project['emi']>;
  masterPlan: string;
  locationMap: string;
  priceDetails: NonNullable<Project['priceDetails']>;
};

export const revalidate = 300;

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata('/projects');
}

// Hero copy for the well-known project types. Admin-added categories fall back
// to a generic title/description built from their label.
const TYPE_INFO: Record<string, { title: string; description: string }> = {
  residential: {
    title: 'Residential Projects',
    description: 'Premium apartments, flats and villas from trusted developers — ready-to-move and under-construction homes across Pune, Mumbai & KDMC.',
  },
  commercial: {
    title: 'Commercial Projects',
    description: 'Offices, shops, showrooms and retail spaces in prime business hubs — ideal for investment and end-use.',
  },
  plots: {
    title: 'Plots & Land',
    description: 'NA-approved plots and residential land parcels in fast-growing corridors — build your dream home or invest for appreciation.',
  },
};

// ✅ Helper function to normalize developer field
const normalizeDeveloper = (developer: Project['developer']): NormalizedDeveloper => {
  if (!developer) return { name: '', established: '', projectsCount: 0, description: '' };
  if (typeof developer === 'string') {
    return { name: developer, established: '', projectsCount: 0, description: '' };
  }
  return developer;
};

// ✅ Helper function to normalize project data
const normalizeProject = (p: Project): NormalizedProject => ({
  ...p,
  developer: normalizeDeveloper(p.developer),
  soldOut: p.soldOut || false,
  amenities: p.amenities || [],
  floorPlans: p.floorPlans || [],
  nearbyPlaces: p.nearbyPlaces || [],
  emi: p.emi || {},
  masterPlan: p.masterPlan || '',
  locationMap: p.locationMap || '',
  priceDetails: p.priceDetails || {
    range: '',
    perSqft: '',
    configurations: []
  }
});

export default async function ProjectsPage({
  searchParams
}: {
  searchParams: Promise<{
    type?: string;
    q?: string;
    location?: string;
    builder?: string;
    bhk?: string;
    minPrice?: string;
    maxPrice?: string;
    page?: string;
  }>
}) {
  const params = await searchParams;

  // Associatte's own projects (MongoDB) first, then every Mappingg project from
  // Associatte's Postgres copy (lib/mappingg) — curated pages win on a shared slug.
  const [curated, mirror, siteConfig] = await Promise.all([
    getAllProjects(),
    getMirrorProjects(),
    getSiteConfig(),
  ]);
  const projects = [...curated, ...mirror];

  // Dynamic (admin-managed) category lists.
  const allTypeIds = typeIdsOf(siteConfig.propertyTypes);
  const projectTypes = projectTypesOf(siteConfig.propertyTypes);
  // Project-section tabs are always shown; only an admin hiding one removes it.
  const availableTypes = projectTypes.filter((t) => !siteConfig.hiddenTypes.includes(t.id));

  // Active property-type tab — the requested type if it's a real, visible tab,
  // else the first available one.
  const activeType =
    availableTypes.find((t) => t.id === params.type)?.id ??
    availableTypes[0]?.id ??
    'residential';
  const activeInfo = TYPE_INFO[activeType] ?? {
    title: `${typeLabel(activeType, siteConfig.propertyTypes)} Projects`,
    description: `Explore ${typeLabel(activeType, siteConfig.propertyTypes).toLowerCase()} projects across Pune, Mumbai & KDMC.`,
  };

  // Projects section shows ONLY projects (data store `projects.json`) — no merge
  // with properties, so nothing double-shows across the Projects/Properties pages.
  // Only published listings are public; drop pending/hidden ones.
  const uniqueProjects: NormalizedProject[] = [];
  const seenSlugs = new Set<string>();
  for (const p of projects.filter(isPubliclyVisible).map(normalizeProject)) {
    if (seenSlugs.has(p.slug)) continue;
    seenSlugs.add(p.slug);
    uniqueProjects.push(p);
  }

  // Counts drive the tab badge numbers.
  const typeCounts = countByType(uniqueProjects, projectTypes.map((t) => t.id), allTypeIds);

  // ✅ Get unique values for filters
  const getAllLocations = () => Array.from(new Set(uniqueProjects.map((p) => p.location).filter(Boolean)));

  const getAllBuilders = () => Array.from(
    new Set(
      uniqueProjects
        .map((p) => p.developer.name)
        .filter((name): name is string => Boolean(name))
    )
  );

  const getAllBHKs = () => {
    const bhks = new Set<string>();
    uniqueProjects.forEach((p) => {
      p.priceDetails?.configurations?.forEach((c: ProjectConfiguration) => {
        if (c.type) bhks.add(c.type.split(' ')[0] + ' BHK');
      });
    });
    return Array.from(bhks).sort();
  };

  // 🔍 Filter projects
  const filteredProjects = uniqueProjects.filter((project) => {
    const builderName = project.developer.name || '';

    // Property type (tab)
    if (getProjectType(project, allTypeIds) !== activeType) return false;

    // Free-text search across all listing fields (name, location, builder,
    // type, BHK, amenities, price, RERA, synonyms, …).
    if (params.q && !matchesSearch(project, params.q)) return false;

    // Location filter
    if (params.location && project.location?.toLowerCase() !== params.location.toLowerCase()) {
      return false;
    }

    // Builder filter
    if (params.builder) {
      const builderPattern = params.builder.toLowerCase();
      if (!builderName.toLowerCase().includes(builderPattern) && !builderPattern.includes(builderName.toLowerCase())) {
        return false;
      }
    }

    // BHK filter
    if (params.bhk) {
      const bhkPattern = params.bhk.toLowerCase();
      const hasBHK = project.priceDetails?.configurations?.some((c: ProjectConfiguration) =>
        c.type?.toLowerCase().includes(bhkPattern)
      );
      if (!hasBHK) return false;
    }

    // Price filter
    if (params.minPrice || params.maxPrice) {
      const priceText = project.priceDetails?.range || project.price || '';
      const priceNum = parseInt(priceText.replace(/[^0-9]/g, '')) * 100000;
      if (params.minPrice && priceNum < parseInt(params.minPrice)) return false;
      if (params.maxPrice && priceNum > parseInt(params.maxPrice)) return false;
    }

    return true;
  });

  const locations = getAllLocations();
  const locationLabel = (key: string) => MIRROR_CITIES[key]?.name || key;

  // 24 cards per page: ~1,000 projects on one page froze phones.
  const PER_PAGE = 24;
  const pageCount = Math.max(1, Math.ceil(filteredProjects.length / PER_PAGE));
  const currentPage = Math.min(pageCount, Math.max(1, parseInt(params.page || '1', 10) || 1));
  const pageProjects = filteredProjects.slice((currentPage - 1) * PER_PAGE, currentPage * PER_PAGE);
  const builders = getAllBuilders();
  const bhks = getAllBHKs();

  // Carry active filters across type-tab switches.
  const preserved = new URLSearchParams();
  if (params.location) preserved.set('location', params.location);
  if (params.builder) preserved.set('builder', params.builder);
  if (params.q) preserved.set('q', params.q);
  if (params.bhk) preserved.set('bhk', params.bhk);
  const preservedStr = preserved.toString();
  const pageHref = (n: number) => {
    const q = new URLSearchParams(preserved);
    q.set('type', activeType);
    if (n > 1) q.set('page', String(n));
    return `/projects?${q.toString()}`;
  };

  return (
    <main className="min-h-screen bg-gray-50">
      {/* 🔹 Hero Section */}
      <section className="bg-[#101C2E] text-white py-12 lg:py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h1 className="page-title mb-3">
            <span className="accent">{activeInfo.title}</span>
          </h1>
          <p className="text-lg text-white/90 mb-2 max-w-3xl">
            {activeInfo.description}
          </p>
          <p className="text-sm text-white/70 mb-6">
            {filteredProjects.length} {activeInfo.title.toLowerCase()} across {locations.length} cities
          </p>

          {/* 🔹 Property Type Tabs — only types that have listings are shown */}
          {availableTypes.length > 0 && (
            <div className="-mx-4 px-4 sm:mx-0 sm:px-0 mb-5 sm:mb-6">
              <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
                {availableTypes.map((type) => {
                  const isActive = activeType === type.id;
                  return (
                    <a
                      key={type.id}
                      href={`/projects?type=${type.id}${preservedStr ? `&${preservedStr}` : ''}`}
                      className={`flex-shrink-0 px-4 py-2 rounded-full text-sm font-medium transition-all flex items-center gap-2 whitespace-nowrap ${
                        isActive ? 'bg-white text-[#005E60] shadow-lg' : 'bg-white/10 text-white hover:bg-white/20'
                      }`}
                    >
                      {type.label}
                      <span className={`px-2 py-0.5 rounded-full text-xs ${isActive ? 'bg-[#005E60]/10 text-[#005E60]' : 'bg-white/20'}`}>
                        {typeCounts[type.id]}
                      </span>
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* 🔍 Search & Filters Form */}
          <form className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <input type="hidden" name="type" value={activeType} />
            <div className="lg:col-span-2 relative">
              <input
                type="text"
                name="q"
                placeholder="Search project, location, builder..."
                defaultValue={params.q}
                className="w-full px-4 py-3 pl-10 rounded-xl bg-white/10 border border-white/20 text-white placeholder-white/60 focus:outline-none focus:ring-2 focus:ring-[#F8C21C]"
              />
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-white/60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </div>

            <select name="location" defaultValue={params.location}
              className="px-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white focus:outline-none focus:ring-2 focus:ring-[#F8C21C]">
              <option value="">All Locations</option>
              {locations.map(loc => <option key={loc} value={loc} className="text-gray-900">{locationLabel(String(loc))}</option>)}
            </select>

            <select name="builder" defaultValue={params.builder}
              className="px-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white focus:outline-none focus:ring-2 focus:ring-[#F8C21C]">
              <option value="">All Builders</option>
              {builders.map(b => <option key={b} value={b} className="text-gray-900">{b}</option>)}
            </select>

            <select name="bhk" defaultValue={params.bhk}
              className="px-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white focus:outline-none focus:ring-2 focus:ring-[#F8C21C]">
              <option value="">All Configurations</option>
              {bhks.map(b => <option key={b} value={b} className="text-gray-900">{b}</option>)}
            </select>

            <button type="submit" className="lg:col-span-5 w-full btn-primary">
              Filter Projects
            </button>
          </form>

          {/* Active Filters */}
          {(params.q || params.location || params.builder || params.bhk) && (
            <div className="flex flex-wrap gap-2 mt-4">
              {params.q && <span className="px-3 py-1 bg-white/10 rounded-full text-sm">Search: &quot;{params.q}&quot; <a href={`/projects?type=${activeType}`} className="hover:text-[#F8C21C]">×</a></span>}
              {params.location && <span className="px-3 py-1 bg-white/10 rounded-full text-sm">Location: {params.location} <a href={`/projects?type=${activeType}`} className="hover:text-[#F8C21C]">×</a></span>}
              {params.builder && <span className="px-3 py-1 bg-white/10 rounded-full text-sm">Builder: {params.builder} <a href={`/projects?type=${activeType}`} className="hover:text-[#F8C21C]">×</a></span>}
              {params.bhk && <span className="px-3 py-1 bg-white/10 rounded-full text-sm">BHK: {params.bhk} <a href={`/projects?type=${activeType}`} className="hover:text-[#F8C21C]">×</a></span>}
            </div>
          )}
        </div>
      </section>

      {/* 🔹 Stats Bar */}
      <section className="bg-white border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap justify-center gap-6 text-sm">
          <span className="flex items-center gap-2 text-gray-600"><span className="w-2 h-2 rounded-full bg-[#005E60]"></span><strong className="text-gray-900">{filteredProjects.length}</strong> Projects</span>
          <span className="flex items-center gap-2 text-gray-600"><span className="w-2 h-2 rounded-full bg-[#F8C21C]"></span><strong className="text-gray-900">{locations.length}</strong> Locations</span>
          <span className="flex items-center gap-2 text-gray-600"><span className="w-2 h-2 rounded-full bg-[#8B0000]"></span><strong className="text-gray-900">{builders.length}</strong> Builders</span>
        </div>
      </section>

      {/* 🔹 Projects Grid */}
      <section className="py-12 lg:py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {filteredProjects.length === 0 ? (
            <div className="text-center py-16">
              <p className="text-gray-500 text-lg mb-4">No projects match your filters.</p>
              <a href={`/projects?type=${activeType}`} className="text-[#005E60] hover:underline">Clear all filters</a>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {pageProjects.map((project) => (
                <ProjectCard key={project.slug} project={project} />
              ))}
            </div>
          )}

          {pageCount > 1 && (
            <nav className="mt-10 flex flex-wrap items-center justify-center gap-2" aria-label="Pagination">
              {currentPage > 1 && (
                <a href={pageHref(currentPage - 1)} rel="prev" className="px-4 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:border-[#005E60]">← Previous</a>
              )}
              {Array.from({ length: pageCount }, (_, i) => i + 1)
                .filter((n) => n === 1 || n === pageCount || Math.abs(n - currentPage) <= 2)
                .map((n, i, arr) => (
                  <span key={n} className="flex items-center gap-2">
                    {i > 0 && n - arr[i - 1] > 1 && <span className="text-gray-400">…</span>}
                    <a
                      href={pageHref(n)}
                      aria-current={n === currentPage ? 'page' : undefined}
                      className={`min-w-10 text-center px-3 py-2 rounded-lg border ${n === currentPage ? 'bg-[#005E60] text-white border-[#005E60]' : 'bg-white text-gray-700 border-gray-300 hover:border-[#005E60]'}`}
                    >
                      {n}
                    </a>
                  </span>
                ))}
              {currentPage < pageCount && (
                <a href={pageHref(currentPage + 1)} rel="next" className="px-4 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:border-[#005E60]">Next →</a>
              )}
            </nav>
          )}
        </div>
      </section>
    </main>
  );
}