// Terrain elevation sampling for the terrain-aware flight planner.
// Offline Demo Mode uses the bundled Mae Hong Son grid (real Open-Elevation /
// SRTM-Copernicus derived values, see server/data/elevation-mae-hong-son.json).
// Live mode can refresh/add regional grids via server/integrations/elevation.ts.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata } from '../shared/types.ts';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'data');

export interface ElevationGrid {
  region: string;
  bbox: [number, number, number, number]; // minLng, minLat, maxLng, maxLat
  lats: number[];
  lons: number[];
  elevation: number[]; // row-major: lats[i] * lons.length + j
  meta: DataSourceMetadata & { resolutionNote?: string };
}

let grid: ElevationGrid | null = null;
let gridPromise: Promise<ElevationGrid | null> | null = null;

export async function loadElevationGrid(): Promise<ElevationGrid | null> {
  if (grid) return grid;
  if (!gridPromise) gridPromise = loadBundled();
  return gridPromise;
}

async function loadBundled(): Promise<ElevationGrid | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(DATA_DIR, 'elevation-mae-hong-son.json'), 'utf8')) as {
      meta: Record<string, unknown>; lats: number[]; lons: number[]; elevation: number[];
    };
    grid = {
      region: String(raw.meta.region ?? 'Mae Hong Son'),
      bbox: raw.meta.bbox as [number, number, number, number],
      lats: raw.lats,
      lons: raw.lons,
      elevation: raw.elevation,
      meta: raw.meta as unknown as ElevationGrid['meta'],
    };
    return grid;
  } catch {
    return null; // no terrain coverage — callers must handle honestly
  }
}

export function setElevationGrid(g: ElevationGrid | null): void {
  grid = g;
}

/** Synchronous accessor for the engine tick (grid is loaded once at boot). */
export function getElevationGridSync(): ElevationGrid | null {
  return grid;
}

/**
 * Conservative climb budget (metres) for a leg: the aircraft must climb to at
 * least terrain-max + cruise AGL above the departure ground elevation. Uses the
 * terrain profile along the leg, NOT just endpoint elevations — a ridge between
 * two low endpoints must still be climbed over. Falls back to endpoint delta
 * (and flags coverageMissing) when the grid has no coverage.
 * Conservative by design: overestimates battery need, never underestimates.
 */
export function climbBudgetM(
  from: [number, number],
  to: [number, number],
  totalKm: number,
  cruiseAglM: number,
  g: ElevationGrid | null = grid,
): { climbM: number; descentM: number; terrainMaxM: number | null; coverageMissing: boolean } {
  const gFrom = sampleElevation(from[0], from[1], g);
  const gTo = sampleElevation(to[0], to[1], g);
  const terr = maxTerrainAlong(from, to, totalKm, 0.4, g);
  const coverageMissing = gFrom === null || gTo === null || terr.missing || terr.maxM === -Infinity;
  if (coverageMissing) {
    // honest fallback: endpoint delta only, flagged as an approximation
    const a = gFrom ?? 0, b = gTo ?? 0;
    return { climbM: Math.max(0, b - a), descentM: Math.max(0, a - b), terrainMaxM: null, coverageMissing: true };
  }
  const terrainMaxM = terr.maxM;
  const cruiseAlt = terrainMaxM + cruiseAglM;
  return {
    climbM: Math.max(0, cruiseAlt - gFrom),
    descentM: Math.max(0, cruiseAlt - gTo),
    terrainMaxM,
    coverageMissing: false,
  };
}

/** Bilinear elevation sample (metres). Returns null outside coverage. */
export function sampleElevation(lon: number, lat: number, g: ElevationGrid | null = grid): number | null {
  if (!g) return null;
  const { lats, lons, elevation } = g;
  if (lon < g.bbox[0] || lon > g.bbox[2] || lat < g.bbox[1] || lat > g.bbox[3]) return null;
  // find cell (clamped — callers must check bbox first)
  let j = 0;
  while (j < lons.length - 2 && lons[j + 1] < lon) j++;
  let i = 0;
  while (i < lats.length - 2 && lats[i + 1] < lat) i++;
  if (lon >= lons[lons.length - 1]) j = lons.length - 2;
  if (lat >= lats[lats.length - 1]) i = lats.length - 2;
  const x0 = lons[j], x1 = lons[j + 1], y0 = lats[i], y1 = lats[i + 1];
  const tx = x1 > x0 ? (lon - x0) / (x1 - x0) : 0;
  const ty = y1 > y0 ? (lat - y0) / (y1 - y0) : 0;
  const e00 = elevation[i * lons.length + j];
  const e10 = elevation[i * lons.length + j + 1];
  const e01 = elevation[(i + 1) * lons.length + j];
  const e11 = elevation[(i + 1) * lons.length + j + 1];
  return (e00 * (1 - tx) + e10 * tx) * (1 - ty) + (e01 * (1 - tx) + e11 * tx) * ty;
}

/** Max terrain elevation along a straight path (metres), sampled every ~sampleM. */
export function maxTerrainAlong(
  from: [number, number],
  to: [number, number],
  totalKm: number,
  sampleEveryKm = 0.5,
  g: ElevationGrid | null = grid,
): { maxM: number; samples: number; missing: boolean } {
  const steps = Math.max(1, Math.ceil(totalKm / sampleEveryKm));
  let maxM = -Infinity;
  let missing = false;
  let samples = 0;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const lon = from[0] + (to[0] - from[0]) * t;
    const lat = from[1] + (to[1] - from[1]) * t;
    const e = sampleElevation(lon, lat, g);
    if (e === null) { missing = true; continue; }
    samples++;
    if (e > maxM) maxM = e;
  }
  return { maxM: samples ? maxM : -Infinity, samples, missing };
}
