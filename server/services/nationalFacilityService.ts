// Nationwide Thailand healthcare directory.
// - Bundled OSM snapshot (server/data/national-osm-hospitals.json) keeps Demo
//   Mode offline-capable; live mode can add a bulk Overpass refresh (ONE query
//   for the whole country — never per-facility requests).
// - HCODE / data.go.th integrations are key-gated and merged by official id.
// - Dedup primarily by HCODE/OSM id; coordinates validated against Thailand bbox.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata, DirectoryStats, NationalFacility } from '../../src/shared/types.ts';
import { haversineKm } from '../../src/engine/geo.ts';
import { PROVINCES } from '../data/provinces.ts';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const THAILAND = { minLng: 97.3, maxLng: 105.7, minLat: 5.6, maxLat: 20.5 };

interface Snapshot {
  meta: { source: string; retrievedAt: string; license: string; query: string; count: number };
  facilities: (NationalFacility & { lat: number; lon: number; provinceTag?: string })[];
}

function nearestProvince(lon: number, lat: number): string {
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

export function inThailandBBox(lon: number, lat: number): boolean {
  return lon >= THAILAND.minLng && lon <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat;
}

let directory: NationalFacility[] = [];
let duplicatesRemoved = 0;
let sources: DataSourceMetadata[] = [];

/** Load the bundled snapshot (offline-safe). Returns stats. */
export async function loadBundledDirectory(): Promise<{ stats: DirectoryStats }> {
  const raw = JSON.parse(await readFile(path.join(DATA_DIR, 'national-osm-hospitals.json'), 'utf8')) as Snapshot;
  const seen = new Set<string>();
  const out: NationalFacility[] = [];
  let dup = 0;
  for (const f of raw.facilities) {
    const key = f.hcode ?? f.id; // official id first, then OSM id
    if (seen.has(key)) {
      dup++;
      continue;
    }
    seen.add(key);
    const coordsOk = inThailandBBox(f.lon, f.lat);
    out.push({
      id: f.id,
      name: f.name,
      nameTh: f.nameTh,
      coordinates: coordsOk ? [f.lon, f.lat] : undefined,
      coordsVerified: coordsOk,
      category: 'hospital',
      ownership: f.ownership,
      operator: f.operator,
      province: normalizeProvince(f.provinceTag) ?? nearestProvince(f.lon, f.lat),
      beds: f.beds,
      hcode: f.hcode,
      status: 'registered',
      source: 'OpenStreetMap (Overpass snapshot)',
      retrievedAt: raw.meta.retrievedAt,
    });
  }
  directory = out;
  duplicatesRemoved = dup;
  sources = [
    {
      source: raw.meta.source,
      sourceUrl: 'https://overpass.openstreetmap.fr',
      retrievedAt: raw.meta.retrievedAt,
      status: 'cached',
      isSimulated: false,
      note: `${raw.meta.count} hospital records (${raw.meta.license}). Bundled snapshot — Demo Mode works offline. HCODE/data.go.th need API keys.`,
    },
  ];
  return { stats: computeStats() };
}

function normalizeProvince(tag?: string): string | undefined {
  if (!tag) return undefined;
  const t = tag.trim();
  const hit = PROVINCES.find((p) => p.name.toLowerCase() === t.toLowerCase());
  return hit?.name ?? (t.toLowerCase().includes('bangkok') ? 'Bangkok' : undefined);
}

/** One bulk Overpass query for all of Thailand (hospitals + clinics). Live mode only. */
export async function refreshFromOverpass(timeoutMs = Number(process.env.FETCH_TIMEOUT_MS ?? 60000)): Promise<DataSourceMetadata> {
  const hosts = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  const q = `[out:json][timeout:110];nwr["amenity"~"^(hospital|clinic)$"](5.6,97.3,20.5,105.7);out center tags;`;
  for (const host of hosts) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      const r = await fetch(host, {
        method: 'POST',
        headers: { 'user-agent': 'LIFELINE-demo/1.0', 'content-type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(q)}`,
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as { elements?: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] };
      const seen = new Set(directory.map((f) => f.hcode ?? f.id));
      let added = 0;
      let dup = 0;
      for (const e of data.elements ?? []) {
        const tags = e.tags ?? {};
        const lat = e.lat ?? e.center?.lat;
        const lon = e.lon ?? e.center?.lon;
        const id = `osm_${e.type}_${e.id}`;
        const key = tags['ref:hcode'] ?? id;
        if (seen.has(key)) {
          dup++;
          continue;
        }
        seen.add(key);
        if (lat == null || lon == null || !inThailandBBox(lon, lat)) continue;
        directory.push({
          id,
          name: tags.name || '(unnamed)',
          nameTh: tags['name:th'],
          coordinates: [lon, lat],
          coordsVerified: true,
          category: tags.amenity === 'hospital' ? 'hospital' : 'clinic',
          ownership: (tags.operator || '').toLowerCase().includes('ministry') ? 'public' : tags.operator ? 'private' : 'unknown',
          operator: tags.operator,
          province: normalizeProvince(tags['addr:province']) ?? nearestProvince(lon, lat),
          beds: tags.beds ? Number(tags.beds) : undefined,
          hcode: tags['ref:hcode'],
          status: 'registered',
          source: 'OpenStreetMap live (Overpass bulk query)',
          retrievedAt: new Date().toISOString(),
        });
        added++;
      }
      duplicatesRemoved += dup;
      try {
        await mkdir(CACHE_DIR, { recursive: true });
        await writeFile(path.join(CACHE_DIR, 'overpass-thailand.json'), JSON.stringify({ retrievedAt: new Date().toISOString(), count: directory.length }));
      } catch {}
      return {
        source: 'OpenStreetMap via Overpass — ONE bulk query for all of Thailand',
        sourceUrl: host,
        retrievedAt: new Date().toISOString(),
        status: 'live',
        isSimulated: false,
        note: `+${added} records, ${dup} duplicates removed. No per-facility requests.`,
      };
    } catch {
      continue;
    }
  }
  return {
    source: 'OpenStreetMap via Overpass — bulk query',
    status: 'unavailable',
    isSimulated: false,
    retrievedAt: new Date().toISOString(),
    note: 'All Overpass mirrors unreachable; bundled snapshot remains in use.',
  };
}

export function getDirectory(): NationalFacility[] {
  return directory;
}
export function getDirectorySources(): DataSourceMetadata[] {
  return sources;
}

export function computeStats(): DirectoryStats {
  const byProvince: Record<string, number> = {};
  let hospitals = 0, clinics = 0, primaryCare = 0, pub = 0, priv = 0, unk = 0, verified = 0, missing = 0;
  for (const f of directory) {
    byProvince[f.province] = (byProvince[f.province] ?? 0) + 1;
    if (f.category === 'hospital') hospitals++;
    else if (f.category === 'clinic') clinics++;
    else primaryCare++;
    if (f.ownership === 'public') pub++;
    else if (f.ownership === 'private') priv++;
    else unk++;
    if (f.coordsVerified && f.coordinates) verified++;
    else missing++;
  }
  return {
    totalRecords: directory.length,
    hospitals,
    clinics,
    primaryCare,
    publicFacilities: pub,
    privateFacilities: priv,
    unknownOwnership: unk,
    verifiedCoordinates: verified,
    missingCoordinates: missing,
    duplicatesRemoved,
    byProvince,
    sources,
    benchmarkNote:
      'MOPH 2024 report counted 1,404 hospitals/medical establishments with overnight beds — a benchmark, not a live count. This directory is OSM-sourced and PARTIAL: clinics/primary-care are under-represented until a live bulk refresh or HCODE key is configured.',
  };
}

export interface DirectoryQuery {
  province?: string;
  q?: string;
  category?: string;
  ownership?: string;
  hasCoords?: boolean;
  bbox?: [number, number, number, number]; // minLng,minLat,maxLng,maxLat
  page: number;
  pageSize: number;
}

export function queryDirectory(query: DirectoryQuery): { total: number; page: number; pageSize: number; items: NationalFacility[] } {
  const { page, pageSize } = query;
  let items = directory;
  if (query.province) items = items.filter((f) => f.province === query.province);
  if (query.category) items = items.filter((f) => f.category === query.category);
  if (query.ownership) items = items.filter((f) => f.ownership === query.ownership);
  if (query.hasCoords !== undefined) items = items.filter((f) => (f.coordinates !== undefined) === query.hasCoords);
  if (query.q) {
    const needle = query.q.toLowerCase();
    items = items.filter((f) => f.name.toLowerCase().includes(needle) || (f.nameTh ?? '').toLowerCase().includes(needle) || (f.hcode ?? '').includes(needle));
  }
  if (query.bbox) {
    const [minLng, minLat, maxLng, maxLat] = query.bbox;
    items = items.filter((f) => f.coordinates && f.coordinates[0] >= minLng && f.coordinates[0] <= maxLng && f.coordinates[1] >= minLat && f.coordinates[1] <= maxLat);
  }
  const total = items.length;
  const start = page * pageSize;
  return { total, page, pageSize, items: items.slice(start, start + pageSize) };
}

/** Facilities of a province for the simulation region (hospitals preferred). */
export function facilitiesInProvince(province: string, cap = 12): NationalFacility[] {
  const inProv = directory.filter((f) => f.province === province && f.coordinates);
  inProv.sort((a, b) => (a.category === 'hospital' ? -1 : 1) - (b.category === 'hospital' ? -1 : 1) || a.name.localeCompare(b.name));
  return inProv.slice(0, cap);
}

/** Distance to nearest OTHER hospital in the directory (isolation signal). */
export function isolationKmOf(f: NationalFacility): number {
  if (!f.coordinates) return Infinity;
  let best = Infinity;
  for (const o of directory) {
    if (o.id === f.id || !o.coordinates || o.category !== 'hospital') continue;
    const d = haversineKm(f.coordinates, o.coordinates);
    if (d < best) best = d;
  }
  return best;
}
