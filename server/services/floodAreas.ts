// Extract flood-affected areas from GISTDA GeoJSON features and test facilities
// against them (point-in-polygon / buffered points).
import type { LngLat } from '../../src/shared/types.ts';
import { haversineKm, pointInPolygon } from '../../src/engine/geo.ts';

export interface FloodArea {
  label: string;
  polygon?: [number, number][][]; // GeoJSON polygon coordinates
  point?: LngLat;
  radiusKm?: number;
}

interface GistdaFeature {
  geometry?: { type?: string; coordinates?: unknown };
  properties?: Record<string, unknown>;
}

/** Parse GISTDA (or any GeoJSON) features into FloodArea[] — best effort. */
export function extractFloodAreas(features: unknown[]): FloodArea[] {
  const out: FloodArea[] = [];
  for (const f of features as GistdaFeature[]) {
    const g = f.geometry;
    const props = f.properties ?? {};
    const label = String(props['event'] ?? props['name'] ?? props['label'] ?? 'flood area');
    if (!g?.type || !g.coordinates) continue;
    if (g.type === 'Polygon') {
      out.push({ label, polygon: g.coordinates as [number, number][][] });
    } else if (g.type === 'MultiPolygon') {
      for (const poly of g.coordinates as [number, number][][][]) out.push({ label, polygon: poly });
    } else if (g.type === 'Point') {
      const [lng, lat] = g.coordinates as [number, number];
      out.push({ label, point: [lng, lat], radiusKm: 5 });
    }
  }
  return out;
}

export function pointInFloodArea(p: LngLat, area: FloodArea): boolean {
  if (area.polygon) return pointInPolygon(p, area.polygon);
  if (area.point && area.radiusKm) return haversineKm(p, area.point) <= area.radiusKm;
  return false;
}

/**
 * Authoritative road CLOSURES from disaster features. A flood polygon alone is
 * NOT a closure — only features explicitly flagged as closures count.
 */
export function extractRoadClosures(features: unknown[]): FloodArea[] {
  const out: FloodArea[] = [];
  for (const f of features as GistdaFeature[]) {
    const props = f.properties ?? {};
    const flag = String(
      props['road_closure'] ?? props['closure'] ?? props['road_status'] ?? props['status'] ?? '',
    ).toLowerCase();
    if (!flag.includes('clos') && flag !== 'inaccessible') continue;
    const label = String(props['name'] ?? props['event'] ?? 'official road closure');
    const g = f.geometry;
    if (g?.type === 'Polygon') out.push({ label, polygon: g.coordinates as [number, number][][] });
    else if (g?.type === 'Point') out.push({ label, point: g.coordinates as [number, number], radiusKm: 2 });
  }
  return out;
}
