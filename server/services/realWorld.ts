// Real-world data orchestration: fetch Thai public datasets, cache them with
// provenance, and never silently substitute demo data — failures are reported
// as 'unavailable' (or 'cached'/'stale' with age shown).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata } from '../../src/shared/types.ts';
import { fetchOsmMaeHongSon, type OsmFacility } from '../integrations/osm.ts';
import { fetchTmdWeather, fetchTmdWarnings } from '../integrations/tmd.ts';
import { fetchGistdaFloods } from '../integrations/gistda.ts';
import { fetchMophHospitals } from '../integrations/moph.ts';
import type { FloodArea } from './floodAreas.ts';
import type { WeatherWarning } from '../../src/shared/types.ts';

interface GistdaCache {
  floodAreas: FloodArea[];
  closures: FloodArea[];
}

const CACHE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cache');
const STALE_MS = 6 * 3600 * 1000; // 6h

export interface RealWorldData {
  facilities: OsmFacility[];
  weather: Awaited<ReturnType<typeof fetchTmdWeather>>['weather'];
  warnings: WeatherWarning[];
  floodAreas: FloodArea[];
  closures: FloodArea[];
  mophHospitals: unknown[];
  dataSources: DataSourceMetadata[];
}

async function readCache<T>(name: string): Promise<{ data: T; retrievedAt: string } | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(CACHE_DIR, name), 'utf8')) as { data: T; retrievedAt: string };
    return raw;
  } catch {
    return null;
  }
}

async function writeCache(name: string, data: unknown, retrievedAt: string): Promise<void> {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(path.join(CACHE_DIR, name), JSON.stringify({ data, retrievedAt }, null, 2));
  } catch {
    /* cache is best-effort */
  }
}

async function withCache<T>(
  name: string,
  fetcher: () => Promise<{ data: T; meta: DataSourceMetadata }>,
  isEmpty: (d: T) => boolean = (d) => Array.isArray(d) && d.length === 0,
): Promise<{ data: T | null; meta: DataSourceMetadata }> {
  try {
    const { data, meta } = await fetcher();
    if (data !== null && !isEmpty(data)) {
      await writeCache(name, data, meta.retrievedAt ?? new Date().toISOString());
      return { data, meta: { ...meta, status: 'live' } };
    }
    // empty but reachable -> fall through to cache
    const cached = await readCache<T>(name);
    if (cached) {
      const age = Date.now() - new Date(cached.retrievedAt).getTime();
      return { data: cached.data, meta: { ...meta, status: age > STALE_MS ? 'stale' : 'cached', retrievedAt: cached.retrievedAt, note: `${meta.note ?? ''} Served from cache (age ${Math.round(age / 60000)} min).` } };
    }
    return { data: null, meta: { ...meta, status: 'unavailable' } };
  } catch (err) {
    const cached = await readCache<T>(name);
    if (cached) {
      const age = Date.now() - new Date(cached.retrievedAt).getTime();
      return { data: cached.data, meta: { source: 'cached', status: age > STALE_MS ? 'stale' : 'cached', isSimulated: false, retrievedAt: cached.retrievedAt, note: `Live fetch failed (${String(err)}); served from cache (age ${Math.round(age / 60000)} min).` } };
    }
    return { data: null, meta: { source: 'unavailable', status: 'unavailable', isSimulated: false, note: `Live fetch failed: ${String(err)}; no cache available.` } };
  }
}

/** Fetch (or cache-fallback) all real-world feeds for Thailand / Mae Hong Son. */
export async function loadRealWorldData(region = 'Mae Hong Son'): Promise<RealWorldData> {
  const [osm, tmd, tmdWarn, gistda, moph] = await Promise.all([
    withCache<OsmFacility[]>('osm-maehongson.json', async () => {
      const r = await fetchOsmMaeHongSon(region);
      return { data: r.facilities, meta: r.meta };
    }),
    withCache('tmd-weather.json', async () => {
      const r = await fetchTmdWeather(region);
      return { data: r.weather, meta: r.meta };
    }),
    withCache<WeatherWarning[]>('tmd-warnings.json', async () => {
      const r = await fetchTmdWarnings(region);
      return { data: r.warnings, meta: r.meta };
    }),
    withCache<GistdaCache>(
      'gistda-flood.json',
      async () => {
        const r = await fetchGistdaFloods();
        return { data: { floodAreas: r.floodAreas, closures: r.closures }, meta: r.meta };
      },
      (d) => d.floodAreas.length === 0 && d.closures.length === 0,
    ),
    withCache('moph-hospitals.json', async () => {
      const r = await fetchMophHospitals(region);
      return { data: r.hospitals, meta: r.meta };
    }),
  ]);

  const simMeta: DataSourceMetadata = {
    source: 'Simulated layer — inventories, consumption, emergencies, hub stock, drones, flight',
    status: 'simulated',
    isSimulated: true,
    note: 'Real-world mode keeps all medical/operational data simulated; only geography/weather/flood layers are real.',
  };

  return {
    facilities: osm.data ?? [],
    weather: tmd.data ?? null,
    warnings: tmdWarn.data ?? [],
    floodAreas: gistda.data?.floodAreas ?? [],
    closures: gistda.data?.closures ?? [],
    mophHospitals: moph.data ?? [],
    dataSources: [osm.meta, tmd.meta, tmdWarn.meta, gistda.meta, moph.meta, simMeta],
  };
}
