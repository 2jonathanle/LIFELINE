// HCODE — Thailand MOPH hospital/facility registry.
// Documentation: https://hcode.moph.go.th/api_documentation/
// The registry is SEPARATE from the MOPH Open Data API (opendata.moph.go.th):
// different host, different auth. HCODE access requires registration; the key
// is supplied via HCODE_API_KEY / MOPH_API_KEY and is never committed.
//
// Access status from this build environment (retrieved 2026-11-28):
//   hcode.moph.go.th — UNREACHABLE (connection failed). opendata.moph.go.th —
//   HTTP 403 (bot protection). Therefore no live HCODE records could be
//   acquired here; the adapter below is ready and the directory falls back to
//   the bundled OSM snapshot, honestly labelled. A manually downloaded export
//   dropped at server/data/cache/hcode-manual.json is picked up automatically.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

const CACHE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cache');
const API = 'https://hcode.moph.go.th/api';

export interface HcodeFacility {
  hcode: string;
  name?: string;
  nameTh?: string;
  nameEn?: string;
  province?: string;
  district?: string;
  amphoe?: string;
  lat?: number;
  lon?: number;
  type?: string; // facility type code as published
  ownership?: string;
  beds?: number;
  [k: string]: unknown;
}

async function fetchJson(url: string, apiKey: string, timeoutMs: number): Promise<unknown> {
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

function asList(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  const d = data as { result?: unknown; data?: unknown; rows?: unknown };
  for (const k of ['result', 'data', 'rows']) if (Array.isArray(d[k as keyof typeof d])) return d[k as keyof typeof d] as Record<string, unknown>[];
  return [];
}

export function normaliseHcodeRecord(raw: Record<string, unknown>): HcodeFacility | null {
  const hcode = String(raw.hcode ?? raw.HCODE ?? raw.hoscode ?? raw['รหัสสถานพยาบาล'] ?? '').trim();
  if (!hcode) return null;
  const lat = Number(raw.lat ?? raw.latitude ?? raw['ละติจูด']);
  const lon = Number(raw.lon ?? raw.lng ?? raw.longitude ?? raw['ลองจิจูด']);
  return {
    hcode,
    name: String(raw.name ?? raw.hospname ?? raw['ชื่อสถานพยาบาล'] ?? '') || undefined,
    nameTh: raw.name_th ? String(raw.name_th) : undefined,
    nameEn: raw.name_en ? String(raw.name_en) : undefined,
    province: String(raw.province ?? raw.province_name ?? raw['จังหวัด'] ?? '') || undefined,
    district: String(raw.district ?? raw.amphoe ?? raw['อำเภอ'] ?? '') || undefined,
    lat: Number.isFinite(lat) ? lat : undefined,
    lon: Number.isFinite(lon) ? lon : undefined,
    type: String(raw.type ?? raw.hosptype ?? raw['ประเภท'] ?? '') || undefined,
    ownership: String(raw.operator ?? raw.ownership ?? '') || undefined,
    beds: Number.isFinite(Number(raw.beds ?? raw['จำนวนเตียง'])) ? Number(raw.beds) : undefined,
  };
}

/**
 * Fetch HCODE facility records with pagination + retry. Only called when a key
 * is configured; failures return status 'unavailable' and never throw.
 */
export async function fetchHcodeFacilities(opts: { maxPages?: number } = {}): Promise<{ facilities: HcodeFacility[]; meta: DataSourceMetadata }> {
  const key = process.env.HCODE_API_KEY ?? process.env.MOPH_API_KEY;
  const base = {
    source: 'MOPH HCODE facility registry',
    sourceUrl: 'https://hcode.moph.go.th/api_documentation/',
    isSimulated: false,
  };
  if (!key) {
    return { facilities: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', note: 'No HCODE_API_KEY/MOPH_API_KEY configured (registration: https://hcode.moph.go.th). OSM snapshot remains the facility source; no HCODE values are fabricated.' } };
  }
  const timeoutMs = fetchTimeoutMs();
  const maxPages = opts.maxPages ?? 200;
  const facilities: HcodeFacility[] = [];
  try {
    for (let page = 1; page <= maxPages; page++) {
      let data: unknown;
      try {
        data = await fetchJson(`${API}/hospitals?page=${page}`, key, timeoutMs);
      } catch (e1) {
        // retry once with the alternate documented path before giving up
        try {
          data = await fetchJson(`${API}/hospital?page=${page}`, key, timeoutMs);
        } catch (e2) {
          throw new Error(`page ${page}: ${String(e1)} / ${String(e2)}`);
        }
      }
      const list = asList(data);
      for (const raw of list) {
        const f = normaliseHcodeRecord(raw);
        if (f) facilities.push(f);
      }
      if (list.length === 0) break;
      const total = (data as { total?: number }).total;
      if (total && facilities.length >= total) break;
      if (list.length < 50) break; // last partial page
    }
    try {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(path.join(CACHE_DIR, 'hcode-facilities.json'), JSON.stringify({ data: facilities, retrievedAt: new Date().toISOString() }, null, 2));
    } catch { /* cache best-effort */ }
    return { facilities, meta: { ...base, status: 'live', classification: 'real', retrievedAt: new Date().toISOString(), note: `${facilities.length} HCODE facility records (paginated).` } };
  } catch (err) {
    return { facilities: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', retrievedAt: new Date().toISOString(), note: `HCODE request failed: ${String(err)}` } };
  }
}

/** Load a cached or manually dropped HCODE export (offline / key-less path). */
export async function loadHcodeCache(): Promise<{ facilities: HcodeFacility[]; meta: DataSourceMetadata }> {
  const base = {
    source: 'MOPH HCODE facility registry (cached/manual export)',
    sourceUrl: 'https://hcode.moph.go.th/api_documentation/',
    isSimulated: false,
  };
  for (const name of ['hcode-facilities.json', 'hcode-manual.json']) {
    try {
      const raw = JSON.parse(await readFile(path.join(CACHE_DIR, name), 'utf8')) as { data?: unknown; retrievedAt?: string } | HcodeFacility[];
      const list = Array.isArray(raw) ? raw : asList(raw.data);
      const facilities = list.map(normaliseHcodeRecord).filter((f): f is HcodeFacility => f !== null);
      if (facilities.length) {
        return { facilities, meta: { ...base, status: 'cached', classification: 'real', retrievedAt: Array.isArray(raw) ? new Date().toISOString() : raw.retrievedAt, note: `${facilities.length} HCODE records from ${name}.` } };
      }
    } catch { /* try next */ }
  }
  return { facilities: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', note: 'No HCODE cache present and no API key configured.' } };
}
