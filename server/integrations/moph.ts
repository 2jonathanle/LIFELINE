// Thailand Ministry of Public Health open data — https://opendata.moph.go.th
// The MOPH open-data portal requires an API key (MOPH_API_KEY). HCODE
// (https://hcode.moph.go.th) documents the facility registry. Without
// credentials the feed is honestly 'unavailable'; OSM covers facilities.
import type { DataSourceMetadata } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

const API = 'https://opendata.moph.go.th/api';

async function fetchJson(url: string, apiKey: string, timeoutMs = fetchTimeoutMs()): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { 'api-key': apiKey, accept: 'application/json' }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** MOPH hospital endpoint URL for a province (pure — testable). */
export function mophHospitalUrl(province: string): string {
  return `${API}/hospital?province=${encodeURIComponent(province)}`;
}

export async function fetchMophHospitals(province = 'Mae Hong Son'): Promise<{ hospitals: unknown[]; meta: DataSourceMetadata }> {
  const key = process.env.MOPH_API_KEY;
  const base: Omit<DataSourceMetadata, 'status' | 'retrievedAt'> = {
    source: 'Thailand Ministry of Public Health open data / HCODE facility registry',
    sourceUrl: 'https://opendata.moph.go.th/ , https://hcode.moph.go.th/api_documentation/',
    isSimulated: false,
    note: 'Requires MOPH_API_KEY (registration on opendata.moph.go.th).',
  };
  if (!key) {
    return { hospitals: [], meta: { ...base, status: 'unavailable', note: 'No MOPH_API_KEY configured; facility locations come from OpenStreetMap instead.' } };
  }
  try {
    const data = (await fetchJson(mophHospitalUrl(province), key)) as unknown;
    const list = Array.isArray(data) ? data : ((data as { result?: unknown[]; data?: unknown[] }).result ?? (data as { data?: unknown[] }).data ?? []);
    return {
      hospitals: list,
      meta: { ...base, status: 'live', retrievedAt: new Date().toISOString(), note: `${list.length} MOPH facility records for Mae Hong Son.` },
    };
  } catch (err) {
    return { hospitals: [], meta: { ...base, status: 'unavailable', retrievedAt: new Date().toISOString(), note: `MOPH request failed: ${String(err)}` } };
  }
}
