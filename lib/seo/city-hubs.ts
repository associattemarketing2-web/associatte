// lib/seo/city-hubs.ts
//
// Data for the /new-projects city pages: every public listing (curated + Mappingg)
// grouped by city and locality.

import type { Project } from '@/types/project';
import { MIRROR_CITIES } from '@/lib/mappingg/projects';
import { areaName, bhkSummary, cleanPrice, developerName, getPublicListings, listingPath } from './listings';

export interface HubCard {
  slug: string;
  path: string;
  name: string;
  area: string;
  developer: string;
  bhk: string;
  price: string;
  possession: string;
  status: string;
  image: string;
}

export const HUB_CITY_KEYS = Object.keys(MIRROR_CITIES);
export const hubCityName = (key: string) => MIRROR_CITIES[key]?.name || key;

const STATUS_LABEL = (p: Project) =>
  p.soldOut === true ? 'Sold out' : p.isNewLaunch === true ? 'New launch' : /ready/i.test(String(p.possessionDate || '')) ? 'Ready to move' : '';

export function toCard(p: Project): HubCard {
  const price = cleanPrice(p.priceDetails?.range || p.price);
  return {
    slug: p.slug,
    path: listingPath(p),
    name: p.name,
    area: areaName(p),
    developer: developerName(p),
    bhk: bhkSummary(p) || (p.priceDetails?.configurations || []).map((c) => c.type).slice(0, 3).join(', '),
    price: /\d/.test(price) ? price : 'Price on request',
    possession: String(p.possessionDate || ''),
    status: STATUS_LABEL(p),
    image: p.image || '',
  };
}

export async function cityListings(key: string): Promise<Project[]> {
  return (await getPublicListings()).filter((p) => String(p.location || '').toLowerCase() === key);
}

/** Cities with at least one listing, with their counts, largest first. */
export async function citiesWithCounts(): Promise<{ key: string; name: string; count: number }[]> {
  const all = await getPublicListings();
  return HUB_CITY_KEYS.map((key) => ({ key, name: hubCityName(key), count: all.filter((p) => String(p.location || '').toLowerCase() === key).length }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
}

/** Localities of a city, most projects first. */
export function byLocality(list: Project[]): { area: string; items: Project[] }[] {
  const m = new Map<string, Project[]>();
  for (const p of list) {
    const a = areaName(p) || 'Other areas';
    m.set(a, [...(m.get(a) || []), p]);
  }
  return [...m.entries()].map(([area, items]) => ({ area, items })).sort((a, b) => b.items.length - a.items.length || a.area.localeCompare(b.area));
}
