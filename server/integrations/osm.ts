// OpenStreetMap integration — healthcare facilities in Mae Hong Son, Thailand.
// Tries Overpass mirrors, falls back to Nominatim. No API key required.
import type { DataSourceMetadata } from '../../src/shared/types.ts';

export interface OsmFacility {
  id: string;
  name: string;
  coordinates: [number, number];
  kind: 'hospital' | 'clinic';
  osmId?: string;
}

const MAE_HONG_SON_BBOX = '18.2,97.2,19.95,98.3'; // S,W,N,E — Mae Hong Son Province
const OVERPASS_HOSTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
];
const UA = 'LIFELINE-hackathon-demo/1.0 (Thailand medical logistics demo)';

async function fetchJson(url: string, body?: string, timeoutMs = Number(process.env.FETCH_TIMEOUT_MS ?? 20000)): Promise<unknown> {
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

async function viaOverpass(): Promise<OsmFacility[]> {
  const q = `[out:json][timeout:20];nwr["amenity"~"^(hospital|clinic)$"](${MAE_HONG_SON_BBOX});out center tags 200;`;
  let lastErr = '';
  for (const host of OVERPASS_HOSTS) {
    try {
      const data = (await fetchJson(host, `data=${encodeURIComponent(q)}`)) as { elements?: unknown[] };
      const els = data.elements ?? [];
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
      if (out.length > 0) return out;
      lastErr = 'empty result';
    } catch (err) {
      lastErr = String(err);
    }
  }
  throw new Error(`overpass failed: ${lastErr}`);
}

async function viaNominatim(): Promise<OsmFacility[]> {
  const q = encodeURIComponent('hospital, Mae Hong Son, Thailand');
  const data = (await fetchJson(
    `https://nominatim.openstreetmap.org/search?q=${q}&format=json&limit=20&countrycodes=th`,
    undefined,
    15000,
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

export async function fetchOsmMaeHongSon(): Promise<{ facilities: OsmFacility[]; meta: DataSourceMetadata }> {
  const retrievedAt = new Date().toISOString();
  try {
    const facilities = await viaOverpass();
    return {
      facilities,
      meta: {
        source: 'OpenStreetMap via Overpass API — hospitals/clinics, Mae Hong Son Province',
        sourceUrl: OVERPASS_HOSTS[0],
        retrievedAt,
        status: 'live',
        isSimulated: false,
      },
    };
  } catch {
    const facilities = await viaNominatim();
    return {
      facilities,
      meta: {
        source: 'OpenStreetMap via Nominatim — hospitals, Mae Hong Son Province',
        sourceUrl: 'https://nominatim.openstreetmap.org',
        retrievedAt,
        status: facilities.length > 0 ? 'live' : 'unavailable',
        isSimulated: false,
        note: facilities.length > 0 ? 'Overpass unreachable; Nominatim fallback used' : 'no results',
      },
    };
  }
}
