// Thailand administrative boundary helpers.
// Boundaries: bundled simplified GADM province polygons (server/data/thailand-provinces.geojson).
// Used for (a) province assignment by point-in-polygon and (b) verifying that a
// coordinate is actually inside Thailand — a bounding box alone is not proof.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pointInPolygon } from '../../src/engine/geo.ts';
import { PROVINCES } from '../data/provinces.ts';
import { haversineKm } from '../../src/engine/geo.ts';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
// slightly padded bbox — a coordinate in the pad is "suspected outside", not "verified"
const THAILAND_PAD = { minLng: 96.5, maxLng: 106.5, minLat: 4.8, maxLat: 21.3 };

interface ProvincePoly {
  name: string;
  polygons: [number, number][][][]; // array of polygons, each = rings
  bbox: { minLng: number; maxLng: number; minLat: number; maxLat: number };
}

let provinces: ProvincePoly[] | null = null;
let boundaryMeta: Record<string, unknown> | null = null;

/** Load (once) the bundled GADM province boundaries. */
export async function loadBoundaries(): Promise<{ count: number; meta: Record<string, unknown> | null }> {
  if (provinces) return { count: provinces.length, meta: boundaryMeta };
  const raw = JSON.parse(await readFile(path.join(DATA_DIR, 'thailand-provinces.geojson'), 'utf8')) as {
    meta?: Record<string, unknown>;
    features: { properties: { name: string }; geometry: { type: string; coordinates: unknown } }[];
  };
  boundaryMeta = raw.meta ?? null;
  provinces = raw.features.map((f) => {
    const g = f.geometry;
    const polygons: [number, number][][][] =
      g.type === 'Polygon'
        ? [g.coordinates as [number, number][][]]
        : (g.coordinates as [number, number][][][]);
    let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const poly of polygons) {
      for (const ring of poly) {
        for (const [x, y] of ring) {
          if (x < minLng) minLng = x;
          if (x > maxLng) maxLng = x;
          if (y < minLat) minLat = y;
          if (y > maxLat) maxLat = y;
        }
      }
    }
    return { name: f.properties.name, polygons, bbox: { minLng, maxLng, minLat, maxLat } };
  });
  return { count: provinces.length, meta: boundaryMeta };
}

/** Point-in-polygon against every province polygon. Returns province name or null. */
export function provinceAt(lon: number, lat: number): string | null {
  if (!provinces) return null;
  const pt: [number, number] = [lon, lat];
  for (const p of provinces) {
    const b = p.bbox; // cheap reject before the expensive ray cast
    if (lon < b.minLng || lon > b.maxLng || lat < b.minLat || lat > b.maxLat) continue;
    for (const poly of p.polygons) {
      if (pointInPolygon(pt, poly)) return p.name;
    }
  }
  return null;
}

/** Is the coordinate inside any Thai province polygon (authoritative check)? */
export function isInsideThailand(lon: number, lat: number): boolean {
  return provinceAt(lon, lat) !== null;
}

/** Coarse bbox check — only used to label "suspected outside" candidates. */
export function inThailandPadBBox(lon: number, lat: number): boolean {
  return lon >= THAILAND_PAD.minLng && lon <= THAILAND_PAD.maxLng && lat >= THAILAND_PAD.minLat && lat <= THAILAND_PAD.maxLat;
}

/** Nearest provincial capital — clearly-labelled fallback only. */
export function nearestProvinceCapital(lon: number, lat: number): string {
  let best = 'Unknown';
  let bestD = Infinity;
  for (const p of PROVINCES) {
    const d = haversineKm([lon, lat], p.capital);
    if (d < bestD) {
      bestD = d;
      best = p.name;
    }
  }
  return best;
}

export function boundariesLoaded(): boolean {
  return provinces !== null;
}
