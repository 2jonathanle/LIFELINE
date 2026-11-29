// Thailand Meteorological Department (TMD) weather — https://data.tmd.go.th
// Requires OAuth2 client credentials (free registration at data.tmd.go.th).
// Without TMD_CLIENT_ID / TMD_CLIENT_SECRET the feed is honestly 'unavailable'.
import type { DataSourceMetadata, WeatherState, WeatherWarning } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';
import { PROVINCES } from '../data/provinces.ts';

/** Capital [lng, lat] of a province — the anchor for "nearest weather station". */
export function provinceCenter(province: string): [number, number] {
  return PROVINCES.find((p) => p.name === province)?.capital ?? [97.9667, 19.3015];
}

const TOKEN_URL = 'https://data.tmd.go.th/oauth/token';
const API_URL = 'https://data.tmd.go.th/api/index1.php';

async function fetchJson(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? fetchTimeoutMs());
  try {
    const r = await fetch(url, { method: opts.method ?? 'GET', headers: opts.headers, body: opts.body, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

export async function fetchTmdWeather(province = 'Mae Hong Son'): Promise<{ weather: WeatherState | null; meta: DataSourceMetadata }> {
  const id = process.env.TMD_CLIENT_ID;
  const secret = process.env.TMD_CLIENT_SECRET;
  const base: Omit<DataSourceMetadata, 'status' | 'retrievedAt' | 'observedAt'> = {
    source: 'Thailand Meteorological Department — data.tmd.go.th',
    sourceUrl: API_URL,
    isSimulated: false,
    note: 'Requires free TMD OAuth2 registration (TMD_CLIENT_ID / TMD_CLIENT_SECRET).',
  };
  if (!id || !secret) {
    return { weather: null, meta: { ...base, status: 'unavailable', note: 'No TMD credentials configured (TMD_CLIENT_ID/TMD_CLIENT_SECRET).' } };
  }
  try {
    const token = (await fetchJson(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
      body: 'grant_type=client_credentials',
    })) as { access_token: string };
    const obs = (await fetchJson(`${API_URL}/weather-observation?type=3hour`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    })) as { WeatherObservations?: { Stations?: { StationName?: string; Latitude?: number; Longitude?: number; Observe?: { WindSpeed?: string; WindDirection?: string; Rainfall?: string; Temperature?: string; ObservedDateTime?: string } }[] } };
    const stations = obs.WeatherObservations?.Stations ?? [];
    // pick the station NEAREST to the selected province's capital;
    // never silently fall back to an arbitrary first station
    const REGION_CENTER = provinceCenter(province);
    const withCoords = stations.filter((s) => s.Latitude !== undefined && s.Longitude !== undefined) as (typeof stations[number] & { Latitude: number; Longitude: number })[];
    const st = withCoords.length
      ? withCoords.sort((a, b) => {
          const da = (a.Latitude - REGION_CENTER[1]) ** 2 + (a.Longitude - REGION_CENTER[0]) ** 2;
          const db = (b.Latitude - REGION_CENTER[1]) ** 2 + (b.Longitude - REGION_CENTER[0]) ** 2;
          return da - db;
        })[0]
      : stations.find((s) => (s.StationName ?? '').toLowerCase().includes(province.toLowerCase()));
    const o = st?.Observe;
    if (!o) throw new Error('no observations for the region station');
    const windKmh = Number(o.WindSpeed ?? 0) * 1.852; // knots -> km/h approx
    const windDir = o.WindDirection !== undefined && o.WindDirection !== null && o.WindDirection !== '' ? Number(o.WindDirection) : null;
    return {
      weather: {
        windKmh,
        windFromDeg: Number.isFinite(windDir) ? windDir : null, // null = unknown, never fabricated
        storms: [],
        warnings: [],
      },
      meta: {
        ...base,
        status: 'live',
        retrievedAt: new Date().toISOString(),
        observedAt: o.ObservedDateTime,
        note: `TMD 3-hour observation for ${province}, station ${st?.StationName ?? 'unknown'} (nearest to provincial capital); rainfall ${o.Rainfall ?? 'n/a'} mm, temp ${o.Temperature ?? 'n/a'} C. Simulated drone thresholds only — not aviation limits.`,
      },
    };
  } catch (err) {
    return { weather: null, meta: { ...base, status: 'unavailable', retrievedAt: new Date().toISOString(), note: `TMD request failed: ${String(err)}` } };
  }
}

/**
 * TMD weather warnings. High-severity warnings over a province hold drone
 * missions there (see engine.tryDispatch). Without credentials: none, honestly.
 */
export async function fetchTmdWarnings(province = 'Mae Hong Son'): Promise<{ warnings: WeatherWarning[]; meta: DataSourceMetadata }> {
  const id = process.env.TMD_CLIENT_ID;
  const secret = process.env.TMD_CLIENT_SECRET;
  const base: Omit<DataSourceMetadata, 'status' | 'retrievedAt'> = {
    source: 'Thailand Meteorological Department — weather warnings (data.tmd.go.th)',
    sourceUrl: API_URL,
    isSimulated: false,
    note: 'Requires free TMD OAuth2 registration (TMD_CLIENT_ID / TMD_CLIENT_SECRET).',
  };
  if (!id || !secret) {
    return { warnings: [], meta: { ...base, status: 'unavailable', note: 'No TMD credentials configured.' } };
  }
  try {
    const token = (await fetchJson(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
      body: 'grant_type=client_credentials',
    })) as { access_token: string };
    const data = (await fetchJson(`${API_URL}/warning`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    })) as { warnings?: { Province?: { Name_EN?: string }; Severity?: string; Header?: string; PublishDate?: string }[] } | { data?: unknown };
    const list = (data as { warnings?: unknown[] }).warnings ?? [];
    const warnings: WeatherWarning[] = (list as { Province?: { Name_EN?: string }; Severity?: string; Header?: string; PublishDate?: string }[])
      .filter((w) => (w.Province?.Name_EN ?? '').toLowerCase().includes(province.toLowerCase()))
      .map((w) => ({
        source: 'TMD warning',
        province: w.Province?.Name_EN ?? province,
        severity: (w.Severity ?? 'low').toLowerCase() === 'high' ? 'high' : (w.Severity ?? 'low').toLowerCase() === 'medium' ? 'medium' : 'low',
        text: w.Header ?? 'weather warning',
        observedAt: w.PublishDate,
        isSimulated: false,
      }));
    return {
      warnings,
      meta: { ...base, status: 'live', retrievedAt: new Date().toISOString(), note: `${warnings.length} active warning(s) for Mae Hong Son; high-severity holds missions.` },
    };
  } catch (err) {
    return { warnings: [], meta: { ...base, status: 'unavailable', retrievedAt: new Date().toISOString(), note: `TMD warning request failed: ${String(err)}` } };
  }
}
