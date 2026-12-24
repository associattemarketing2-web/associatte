// app/api/search-suggestions/route.ts
//
// Powers the autocomplete dropdown under the site search bars. Returns a flat,
// de-duplicated list of suggestion strings (names, builders, localities, cities,
// unit types) built live from published projects + properties.

import { NextRequest, NextResponse } from 'next/server';
import { getAllProjects, getAllProperties } from '@/lib/data-store';
import { getMirrorProjects } from '@/lib/mappingg/projects';
import { isPubliclyVisible } from '@/lib/visibility';
import { buildSuggestions } from '@/lib/suggestions';

// Always reflect the current data store — no build-time caching.
export const dynamic = 'force-dynamic';

// ?links=1 → { suggestions, links }: `links` maps a lowercased project name to its
// page, so the search bars open a project directly when its name is searched.
export async function GET(req: NextRequest) {
  try {
    const [projects, properties, mirror] = await Promise.all([
      getAllProjects(),
      getAllProperties(),
      getMirrorProjects(),
    ]);
    const listings = [...projects, ...properties, ...mirror].filter(isPubliclyVisible);
    const suggestions = buildSuggestions(listings);
    if (!req.nextUrl.searchParams.has('links')) return NextResponse.json(suggestions);
    const links: Record<string, string> = {};
    for (const l of listings) {
      const key = String(l.name || '').trim().toLowerCase();
      if (key && l.slug && !links[key]) links[key] = `/property/${l.slug}`;
    }
    return NextResponse.json({ suggestions, links }, { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=600' } });
  } catch (error) {
    console.error('❌ Error in GET /api/search-suggestions:', error);
    return NextResponse.json([], { status: 500 });
  }
}
