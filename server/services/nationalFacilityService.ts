// Nationwide Thailand healthcare directory.
//
// Data quality model:
// - Bundled OSM snapshot (server/data/national-healthcare.json) keeps Demo Mode
//   offline-capable; live mode can add ONE bulk Overpass refresh for the whole
//   country — never per-facility requests.
// - Category is derived from preserved source tags (amenity / healthcare), never
//   inferred from the query that happened to return the object.
// - Province: OSM addr:province tag > GADM boundary point-in-polygon > nearest
//   provincial capital (always labelled 'nearest-capital-estimated').
// - Coordinates: verified against the GADM boundary polygon ("verified-inside-thailand"),
//   coarse-bbox-only candidates are "suspected-outside-thailand", absent = "missing".
// - Unnamed or unverifiable records go to the 'unverified' data-quality layer and are
//   excluded from the default directory and headline hospital statistics.
// - Dedup: merge only on an official HCODE; otherwise flag likely duplicates
//   (proximity + name) as suspectedDuplicateOf for review — never merge on name alone.
// - HCODE/MOPH portals are key-gated; when unreachable they are reported
//   'unavailable', never silently replaced.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DataSourceMetadata,
  DirectoryLayer,
  DirectoryStats,
  FacilityCategory,
  NationalFacility,
  ProvinceSource,
} from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';
import { haversineKm } from '../../src/engine/geo.ts';
import { mulberry32 } from '../../src/engine/rng.ts';
import { PROVINCES } from '../data/provinces.ts';
import {
  inThailandPadBBox,
  isInsideThailand,
  loadBoundaries,
  nearestProvinceCapital,
  provinceAt,
} from './geoBoundaries.ts';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
// legacy loose bbox kept only for back-compat callers
const THAILAND = { minLng: 97.3, maxLng: 105.7, minLat: 5.6, maxLat: 20.5 };

export function inThailandBBox(lon: number, lat: number): boolean {
  return lon >= THAILAND.minLng && lon <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat;
}

interface RawSnapshot {
  meta: { source: string; sourceUrl?: string; license?: string; retrievedAt?: string; osmBaseTimestamp?: string; query?: string; count?: number; note?: string };
  facilities: Record<string, string | number | undefined>[];
}

// ---------------------------------------------------------------------------
// classification / derivation helpers (pure — unit-testable)
// ---------------------------------------------------------------------------

/** Category from preserved source tags only. */
export function classifyFacility(tags: Record<string, string | number | undefined>): { category: FacilityCategory; source: string } {
  const amenity = String(tags.amenity ?? '').toLowerCase();
  const healthcare = String(tags.healthcare ?? '').toLowerCase();
  if (amenity === 'hospital' || healthcare === 'hospital') return { category: 'hospital', source: `amenity=${tags.amenity ?? '—'}/healthcare=${tags.healthcare ?? '—'}` };
  if (amenity === 'clinic' || healthcare === 'clinic') return { category: 'clinic', source: `amenity=${tags.amenity ?? '—'}/healthcare=${tags.healthcare ?? '—'}` };
  if (amenity === 'doctors' || healthcare === 'doctor' || healthcare === 'doctors') return { category: 'doctors', source: `amenity=${tags.amenity ?? '—'}/healthcare=${tags.healthcare ?? '—'}` };
  if (healthcare === 'centre' || amenity === 'health_post') return { category: 'health-centre', source: `amenity=${tags.amenity ?? '—'}/healthcare=${tags.healthcare ?? '—'}` };
  return { category: 'other', source: `amenity=${tags.amenity ?? '—'}/healthcare=${tags.healthcare ?? '—'}` };
}

export function classifyOwnership(operator?: string): 'public' | 'private' | 'unknown' {
  if (!operator) return 'unknown';
  const o = operator.toLowerCase();
  if (/ministry|moph|สาธารณสุข|public health|government|รัฐบาล/.test(o)) return 'public';
  if (/private|บริษัท|หจก|foundation|มูลนิธิ/.test(o)) return 'private';
  return 'unknown';
}

/** Normalise an OSM addr:province tag (Thai or English) to a canonical province name. */
export function normalizeProvince(tag?: string): string | undefined {
  if (!tag) return undefined;
  const t = tag.trim();
  if (!t) return undefined;
  const hit = PROVINCES.find((p) => p.name.toLowerCase() === t.toLowerCase());
  if (hit) return hit.name;
  if (/bangkok|กรุงเทพ/.test(t.toLowerCase())) return 'Bangkok';
  // Thai province names → match against a Thai-name map when present
  const th = PROVINCES.find((p) => p.nameTh && p.nameTh === t);
  if (th) return th.name;
  return undefined;
}

export interface ProvinceAssignment {
  province: string;
  source: ProvinceSource;
}

/** tag > boundary point-in-polygon > nearest capital (labelled estimate). */
export function assignProvince(tags: Record<string, string | number | undefined>, lon: number, lat: number): ProvinceAssignment {
  const fromTag = normalizeProvince(tags.addr_province ? String(tags.addr_province) : undefined);
  if (fromTag) return { province: fromTag, source: 'osm-addr-tag' };
  const pip = provinceAt(lon, lat);
  if (pip) return { province: pip, source: 'boundary-point-in-polygon' };
  return { province: nearestProvinceCapital(lon, lat), source: 'nearest-capital-estimated' };
}

export type CoordStatus = 'verified-inside-thailand' | 'suspected-outside-thailand' | 'missing';

export function verifyCoordinate(lon: number | undefined, lat: number | undefined): CoordStatus {
  if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat)) return 'missing';
  if (isInsideThailand(lon, lat)) return 'verified-inside-thailand';
  if (inThailandPadBBox(lon, lat)) return 'suspected-outside-thailand'; // near Thailand but outside every province polygon
  return 'suspected-outside-thailand';
}

function normName(n: string): string {
  return n.toLowerCase().replace(/[\s\-.,()/]+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// duplicate detection
// ---------------------------------------------------------------------------

const SAME_NAME_M = 150; // same/similar name within 150 m → suspected
const ANY_NAME_M = 40; // any names within 40 m → suspected (node + building polygon)

/**
 * Flag likely duplicates. Returns a map of record id → primary record id.
 * Records are NOT merged here — only flagged for review. Merging happens only
 * on identical official HCODE in processRecords().
 */
export function flagSuspectedDuplicates(records: { id: string; name: string; named: boolean; coordinates?: [number, number] }[]): Map<string, string> {
  const flagged = new Map<string, string>();
  const withCoords = records.filter((r) => r.coordinates);
  // spatial grid for O(n) proximity
  const cell = 0.02; // ~2 km
  const grid = new Map<string, typeof withCoords>();
  for (const r of withCoords) {
    const key = `${Math.floor(r.coordinates![0] / cell)},${Math.floor(r.coordinates![1] / cell)}`;
    const arr = grid.get(key) ?? [];
    arr.push(r);
    grid.set(key, arr);
  }
  for (const r of withCoords) {
    if (flagged.has(r.id)) continue;
    const [gx, gy] = [Math.floor(r.coordinates![0] / cell), Math.floor(r.coordinates![1] / cell)];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const o of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (o.id === r.id || flagged.has(o.id)) continue;
          const d = haversineKm(r.coordinates!, o.coordinates!) * 1000; // metres
          const sameName = r.named && o.named && normName(r.name) === normName(o.name);
          const similarName = r.named && o.named && (normName(r.name).includes(normName(o.name)) || normName(o.name).includes(normName(r.name)));
          if ((sameName && d <= SAME_NAME_M) || (similarName && d <= SAME_NAME_M) || d <= ANY_NAME_M) {
            // keep the named one as primary; otherwise the lower id
            const primary = r.named && !o.named ? r : !r.named && o.named ? o : r.id < o.id ? r : o;
            const other = primary === r ? o : r;
            flagged.set(other.id, primary.id);
          }
        }
      }
    }
  }
  return flagged;
}

// ---------------------------------------------------------------------------
// directory state
// ---------------------------------------------------------------------------

let directory: NationalFacility[] = []; // default public-facing layer ('verified')
let unverified: NationalFacility[] = []; // data-quality layer
let duplicatesRemoved = 0;
let suspectedDuplicates = 0;
let sources: DataSourceMetadata[] = [];

function toFacility(raw: Record<string, string | number | undefined>, retrievedAt: string): NationalFacility {
  const lon = typeof raw.lon === 'number' ? raw.lon : undefined;
  const lat = typeof raw.lat === 'number' ? raw.lat : undefined;
  const coordsStatus = verifyCoordinate(lon, lat);
  const cls = classifyFacility(raw);
  const name = (raw.name as string | undefined) ?? (raw.name_en as string | undefined) ?? (raw.name_th as string | undefined);
  const named = Boolean(name && name.trim());
  const pa = lon !== undefined && lat !== undefined ? assignProvince(raw, lon, lat) : { province: 'Unknown', source: 'nearest-capital-estimated' as ProvinceSource };
  const layer: DirectoryLayer = named && coordsStatus === 'verified-inside-thailand' ? 'verified' : 'unverified';
  return {
    id: String(raw.id),
    osmType: raw.osmType as string | undefined,
    osmId: raw.osmId as string | undefined,
    name: named ? name!.trim() : '(unnamed)',
    named,
    nameTh: raw.name_th as string | undefined,
    nameEn: raw.name_en as string | undefined,
    coordinates: lon !== undefined && lat !== undefined ? [lon, lat] : undefined,
    coordsStatus,
    category: cls.category,
    categorySource: cls.source,
    ownership: classifyOwnership(raw.operator as string | undefined),
    operator: raw.operator as string | undefined,
    province: pa.province,
    provinceSource: pa.source,
    district: raw.addr_district as string | undefined,
    beds: typeof raw.beds === 'number' ? raw.beds : raw.beds !== undefined ? Number(raw.beds) : undefined,
    hcode: (raw['ref_hcode'] ?? raw.hcode) as string | undefined,
    status: 'registered',
    layer,
    source: 'OpenStreetMap (Overpass snapshot)',
    retrievedAt,
  };
}

/** Convert raw snapshot records → verified directory + unverified layer. */
export function processRecords(rawFacilities: Record<string, string | number | undefined>[], retrievedAt: string): {
  verified: NationalFacility[];
  unverified: NationalFacility[];
  duplicatesRemoved: number;
  suspectedDuplicates: Map<string, string>;
} {
  // 1) merge only on identical official HCODE (rare in OSM; primary path once MOPH key works)
  const byHcode = new Map<string, NationalFacility>();
  const out: NationalFacility[] = [];
  let merged = 0;
  for (const raw of rawFacilities) {
    const f = toFacility(raw, retrievedAt);
    const hc = f.hcode?.trim();
    if (hc) {
      const existing = byHcode.get(hc);
      if (existing) {
        existing.osmRefs = [...(existing.osmRefs ?? [existing.id]), f.id];
        merged++;
        continue;
      }
      byHcode.set(hc, f);
    }
    out.push(f);
  }
  // 2) flag (not merge) likely duplicates by proximity + name
  const flags = flagSuspectedDuplicates(out);
  for (const f of out) {
    const primary = flags.get(f.id);
    if (primary) f.suspectedDuplicateOf = primary;
  }
  const verified = out.filter((f) => f.layer === 'verified');
  const unverified = out.filter((f) => f.layer === 'unverified');
  return { verified, unverified, duplicatesRemoved: merged, suspectedDuplicates: flags };
}

/** Load the bundled snapshot (offline-safe). Memoised — repeated calls are cheap. */
let bundledPromise: Promise<{ stats: DirectoryStats }> | null = null;
export function loadBundledDirectory(): Promise<{ stats: DirectoryStats }> {
  if (!bundledPromise) bundledPromise = loadBundledDirectoryUncached();
  return bundledPromise;
}
async function loadBundledDirectoryUncached(): Promise<{ stats: DirectoryStats }> {
  await loadBoundaries();
  const raw = JSON.parse(await readFile(path.join(DATA_DIR, 'national-healthcare.json'), 'utf8')) as RawSnapshot;
  const processed = processRecords(raw.facilities, raw.meta.retrievedAt ?? new Date().toISOString().slice(0, 10));
  directory = processed.verified;
  unverified = processed.unverified;
  duplicatesRemoved = processed.duplicatesRemoved;
  suspectedDuplicates = processed.suspectedDuplicates.size;
  sources = [
    {
      source: raw.meta.source,
      sourceUrl: raw.meta.sourceUrl ?? 'https://overpass.openstreetmap.fr',
      retrievedAt: raw.meta.retrievedAt,
      observedAt: raw.meta.osmBaseTimestamp,
      status: 'cached',
      isSimulated: false,
      note: `${raw.meta.count ?? raw.facilities.length} raw OSM records (${raw.meta.license ?? '© OSM contributors, ODbL'}). Bundled snapshot — Demo Mode works offline. HCODE/data.go.th need API keys and are reported separately.`,
    },
    {
      source: 'GADM province boundaries (bundled, simplified)',
      sourceUrl: 'https://gadm.org',
      status: 'cached',
      isSimulated: false,
      note: 'Used for province point-in-polygon and inside-Thailand coordinate verification. Bueng Kan uses labelled nearest-capital fallback (boundary source predates the 2011 split).',
    },
    {
      source: 'MOPH HCODE registry (hcode.moph.go.th / data.go.th)',
      sourceUrl: 'https://hcode.moph.go.th/api_documentation/',
      status: 'unavailable',
      isSimulated: false,
      note: 'Requires API key and is unreachable from this environment without credentials; no HCODE values are fabricated. OSM records carry no ref:hcode tags, so HCODE merging is inactive.',
    },
  ];
  return { stats: computeStats() };
}

/** ONE bulk Overpass query for all of Thailand (hospitals + clinics + doctors + healthcare=*). Live mode only. */
export async function refreshFromOverpass(timeoutMs = Math.max(60000, fetchTimeoutMs())): Promise<DataSourceMetadata> { // bulk national query needs a longer budget
  const hosts = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];
  const q = `[out:json][timeout:110];area["ISO3166-1"="TH"]["admin_level"="2"]->.th;(nwr["amenity"~"^(hospital|clinic|doctors)$"](area.th);nwr["healthcare"](area.th););out center tags;`;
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
      const rawFacilities = (data.elements ?? []).map((e) => {
        const t = e.tags ?? {};
        const rec: Record<string, string | number> = { id: `osm_${e.type}_${e.id}`, osmType: e.type, osmId: `${e.type}/${e.id}` };
        for (const [k, v] of Object.entries(t)) rec[k.replace(/:/g, '_')] = v;
        const lat = e.lat ?? e.center?.lat;
        const lon = e.lon ?? e.center?.lon;
        if (lat !== undefined) rec.lat = lat;
        if (lon !== undefined) rec.lon = lon;
        return rec;
      });
      await loadBoundaries();
      const processed = processRecords(rawFacilities, new Date().toISOString().slice(0, 10));
      directory = processed.verified;
      unverified = processed.unverified;
      duplicatesRemoved = processed.duplicatesRemoved;
      suspectedDuplicates = processed.suspectedDuplicates.size;
      try {
        await mkdir(CACHE_DIR, { recursive: true });
        await writeFile(path.join(CACHE_DIR, 'overpass-thailand-raw.json'), JSON.stringify(data));
      } catch {}
      return {
        source: 'OpenStreetMap via Overpass — ONE bulk query for all of Thailand',
        sourceUrl: host,
        retrievedAt: new Date().toISOString(),
        observedAt: (data as { osm3s?: { timestamp_osm_base?: string } }).osm3s?.timestamp_osm_base,
        status: 'live',
        isSimulated: false,
        note: `${rawFacilities.length} raw records → ${directory.length} verified directory + ${unverified.length} unverified layer; ${duplicatesRemoved} HCODE-merged, ${suspectedDuplicates} suspected duplicates flagged. No per-facility requests.`,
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

// ---------------------------------------------------------------------------
// queries
// ---------------------------------------------------------------------------

/** Default public directory (verified layer). */
export function getDirectory(): NationalFacility[] {
  return directory;
}

/** Data-quality layer: unnamed / unverifiable records, retained for inspection. */
export function getUnverified(): NationalFacility[] {
  return unverified;
}

export function getDirectorySources(): DataSourceMetadata[] {
  return sources;
}

export function computeStats(): DirectoryStats {
  const all = [...directory, ...unverified];
  const byProvince: Record<string, number> = {};
  let hospitals = 0, clinics = 0, doctors = 0, healthCentres = 0, other = 0;
  let pub = 0, priv = 0, unk = 0, hcode = 0, named = 0, unnamed = 0;
  let verified = 0, outside = 0, missing = 0;
  for (const f of directory) {
    byProvince[f.province] = (byProvince[f.province] ?? 0) + 1;
    if (f.category === 'hospital') hospitals++;
    else if (f.category === 'clinic') clinics++;
    else if (f.category === 'doctors') doctors++;
    else if (f.category === 'health-centre') healthCentres++;
    else other++;
    if (f.ownership === 'public') pub++;
    else if (f.ownership === 'private') priv++;
    else unk++;
    if (f.hcode) hcode++;
  }
  for (const f of all) {
    if (f.named) named++;
    else unnamed++;
    if (f.coordsStatus === 'verified-inside-thailand') verified++;
    else if (f.coordsStatus === 'missing') missing++;
    else outside++;
  }
  return {
    totalMappedRecords: all.length,
    directoryRecords: directory.length,
    unverifiedRecords: unverified.length,
    hospitals,
    clinics,
    doctors,
    healthCentres,
    otherFacilities: other,
    hcodeIdentified: hcode,
    namedFacilities: named,
    unnamedFacilities: unnamed,
    publicFacilities: pub,
    privateFacilities: priv,
    unknownOwnership: unk,
    verifiedCoordinates: verified,
    suspectedOutsideCoordinates: outside,
    missingCoordinates: missing,
    suspectedDuplicates,
    duplicatesRemoved,
    byProvince,
    provincesCovered: Object.keys(byProvince).length,
    sources,
    coverageNote:
      'OpenStreetMap is a volunteered, incomplete map — NOT an authoritative national hospital census. Counts are mapped OSM records only; clinics/primary care are under-represented until an official HCODE bulk import is configured.',
    benchmarkNote:
      'MOPH 2024 report counted 1,404 hospitals/medical establishments with overnight beds — a benchmark, not a live count. The mapped-OSM hospital count below is partial coverage, not a census.',
  };
}

export interface DirectoryQuery {
  province?: string;
  q?: string;
  category?: string;
  ownership?: string;
  hasCoords?: boolean;
  bbox?: [number, number, number, number]; // minLng,minLat,maxLng,maxLat
  layer?: DirectoryLayer | 'all';
  includeSuspectedDuplicates?: boolean;
  page: number;
  pageSize: number;
}

export function queryDirectory(query: DirectoryQuery): { total: number; page: number; pageSize: number; items: NationalFacility[] } {
  const { page, pageSize } = query;
  const layer = query.layer ?? 'verified';
  let items = layer === 'all' ? [...directory, ...unverified] : layer === 'unverified' ? unverified : directory;
  if (!query.includeSuspectedDuplicates) items = items.filter((f) => !f.suspectedDuplicateOf);
  if (query.province) items = items.filter((f) => f.province === query.province);
  if (query.category) items = items.filter((f) => f.category === query.category);
  if (query.ownership) items = items.filter((f) => f.ownership === query.ownership);
  if (query.hasCoords !== undefined) items = items.filter((f) => (f.coordinates !== undefined) === query.hasCoords);
  if (query.q) {
    const needle = query.q.toLowerCase();
    items = items.filter((f) => f.name.toLowerCase().includes(needle) || (f.nameTh ?? '').toLowerCase().includes(needle) || (f.nameEn ?? '').toLowerCase().includes(needle) || (f.hcode ?? '').includes(needle));
  }
  if (query.bbox) {
    const [minLng, minLat, maxLng, maxLat] = query.bbox;
    items = items.filter((f) => f.coordinates && f.coordinates[0] >= minLng && f.coordinates[0] <= maxLng && f.coordinates[1] >= minLat && f.coordinates[1] <= maxLat);
  }
  const total = items.length;
  const start = page * pageSize;
  return { total, page, pageSize, items: items.slice(start, start + pageSize) };
}

/**
 * Illustrative operational selection for a simulation region: hospitals first,
 * chosen by isolation + geographic spread (greedy farthest-point sampling from
 * the provincial capital), then clinics to fill the cap. NOT alphabetical, and
 * no capacity/demand is implied — this is a demo set, not a needs assessment.
 */
export function facilitiesInProvince(province: string, cap = 12, selectionSeed?: number): NationalFacility[] {
  const inProv = directory.filter((f) => f.province === province && f.coordinates && !f.suspectedDuplicateOf);
  let hospitals = inProv.filter((f) => f.category === 'hospital');
  const others = inProv.filter((f) => f.category !== 'hospital');
  const capital = PROVINCES.find((p) => p.name === province)?.capital;
  const dist = (f: NationalFacility) => (capital ? haversineKm(f.coordinates!, capital) : 0);
  // greedy farthest-point sampling for geographic spread. With a selectionSeed the
  // starting facility and tie-break order are seeded, so different scenarios use
  // different (equally valid) subsets of the SAME real directory records.
  const picked: NationalFacility[] = [];
  let remaining = [...hospitals].sort((a, b) => isolationKmOf(b) - isolationKmOf(a));
  if (selectionSeed !== undefined) {
    const rng = mulberry32(selectionSeed);
    remaining = [...hospitals].sort(() => rng() - 0.5);
  }
  if (remaining.length) picked.push(remaining[0]);
  while (picked.length < Math.min(cap, hospitals.length)) {
    let best: NationalFacility | null = null;
    let bestD = -1;
    for (const f of remaining) {
      if (picked.includes(f)) continue;
      const d = Math.min(...picked.map((p) => haversineKm(f.coordinates!, p.coordinates!)), dist(f));
      if (d > bestD) { bestD = d; best = f; }
    }
    if (!best) break;
    picked.push(best);
  }
  // fill any remaining slots with clinics/other facilities, spread out too
  for (const f of others.sort((a, b) => dist(b) - dist(a))) {
    if (picked.length >= cap) break;
    picked.push(f);
  }
  return picked.slice(0, cap);
}

/** Distance to nearest OTHER hospital in the verified directory (isolation signal). */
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
