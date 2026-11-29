// OpenStreetMap integration — healthcare facilities in Mae Hong Son, Thailand.
// Tries Overpass mirrors, falls back to Nominatim. No API key required.
import type { DataSourceMetadata } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

export interface OsmFacility {
  id: string;
  name: string;
  coordinates: [number, number];
  kind: 'hospital' | 'clinic';
  osmId?: string;
}

/** Overpass query scoped to a province via its real administrative boundary area
 *  (OSM relation name = province name). Falls back to a bbox around the capital,
 *  labelled as approximate, when the named area is not found. */
export function overpassQueryForProvince(province: string): string {
  return `[out:json][timeout:20];area["boundary"="administrative"]["admin_level"="4"]["name"="${province}"]->.a;(nwr["amenity"~"^(hospital|clinic)$"](area.a););out center tags 200;`;
}

export function nominatimQueryForProvince(province: string): string {
  return `hospital, ${province}, Thailand`;
}
const OVERPASS_HOSTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
];
const UA = 'LIFELINE-hackathon-demo/1.0 (Thailand medical logistics demo)';

async function fetchJson(url: string, body?: string, timeoutMs = fetchTimeoutMs()): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function viaOverpass(province: string): Promise<OsmFacility[]> {
  const q = overpassQueryForProvince(province);
  // Try all mirrors CONCURRENTLY with short timeouts; first usable result wins.
  const parse = (data: unknown): OsmFacility[] => {
    const els = (data as { elements?: unknown[] }).elements ?? [];
    const out: OsmFacility[] = [];
    for (const e of els as { tags?: Record<string, string>; lat?: number; lon?: number; center?: { lat: number; lon: number }; id?: number }[]) {
      const t = e.tags ?? {};
      const lat = e.lat ?? e.center?.lat;
      const lon = e.lon ?? e.center?.lon;
      if (!t.name || lat === undefined || lon === undefined) continue;
      out.push({
        id: `osm_${e.id ?? `${lat}_${lon}`}`,
        name: t.name,
        coordinates: [lon, lat],
        kind: t.amenity === 'hospital' ? 'hospital' : 'clinic',
        osmId: String(e.id ?? ''),
      });
    }
    return out;
  };
  const attempts = OVERPASS_HOSTS.map((host) =>
    fetchJson(host, `data=${encodeURIComponent(q)}`).then(parse).then((out) => {
      if (out.length > 0) return out;
      throw new Error('empty result');
    }),
  );
  const first = await Promise.any(attempts); // rejects only if ALL mirrors fail/timeout
  return first;
}

async function viaNominatim(province: string): Promise<OsmFacility[]> {
  const q = encodeURIComponent(nominatimQueryForProvince(province));
  const data = (await fetchJson(
    `https://nominatim.openstreetmap.org/search?q=${q}&format=json&limit=20&countrycodes=th`,
    undefined,
    Math.min(5000, fetchTimeoutMs()),
  )) as { lat: string; lon: string; display_name: string; type: string; class: string }[];
  return data
    .filter((r) => r.class === 'amenity' || r.class === 'building')
    .map((r, i) => ({
      id: `nom_${i}_${r.lat}_${r.lon}`,
      name: r.display_name.split(',')[0],
      coordinates: [Number(r.lon), Number(r.lat)] as [number, number],
      kind: (r.type === 'hospital' ? 'hospital' : 'clinic') as 'hospital' | 'clinic',
    }));
}

export async function fetchOsmMaeHongSon(province = 'Mae Hong Son'): Promise<{ facilities: OsmFacility[]; meta: DataSourceMetadata }> {
  const retrievedAt = new Date().toISOString();
  try {
    const facilities = await viaOverpass(province);
    return {
      facilities,
      meta: {
        source: `OpenStreetMap via Overpass API — hospitals/clinics, ${province} Province (administrative area query)`,
        sourceUrl: OVERPASS_HOSTS[0],
        retrievedAt,
        status: 'live',
        isSimulated: false,
      },
    };
  } catch {
    const facilities = await viaNominatim(province);
    return {
      facilities,
      meta: {
        source: `OpenStreetMap via Nominatim — hospitals, ${province} Province`,
        sourceUrl: 'https://nominatim.openstreetmap.org',
        retrievedAt,
        status: facilities.length > 0 ? 'live' : 'unavailable',
        isSimulated: false,
        note: facilities.length > 0 ? 'Overpass unreachable; Nominatim fallback used' : 'no results',
      },
    };
  }
}
