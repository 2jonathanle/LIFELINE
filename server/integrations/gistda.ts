// GISTDA disaster / flood open API — https://disaster.gistda.or.th/v2/services/open-api
// Requires an API key (GISTDA_API_KEY). Without it the feed is honestly 'unavailable'.
import type { DataSourceMetadata } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';
import { extractFloodAreas, extractRoadClosures, type FloodArea } from '../services/floodAreas.ts';

const API = 'https://disaster.gistda.or.th/v2/services/open-api';
// Exact path from your GISTDA open-api documentation (portal account required):
const FLOOD_PATH = process.env.GISTDA_API_PATH ?? '/flood/1day';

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

export async function fetchGistdaFloods(): Promise<{ floods: unknown[]; floodAreas: FloodArea[]; closures: FloodArea[]; meta: DataSourceMetadata }> {
  const key = process.env.GISTDA_API_KEY;
  const base: Omit<DataSourceMetadata, 'status' | 'retrievedAt'> = {
    source: 'GISTDA — Geoinformatics and Space Technology Development Agency, flood services',
    sourceUrl: API,
    isSimulated: false,
    note: 'Requires GISTDA_API_KEY (registration at disaster.gistda.or.th).',
  };
  if (!key) {
    return { floods: [], floodAreas: [], closures: [], meta: { ...base, status: "unavailable", note: "No GISTDA_API_KEY configured." } };
  }
  try {
    // one-day flood observation layer (path configurable via GISTDA_API_PATH)
    const data = (await fetchJson(`${API}${FLOOD_PATH}`, key)) as { features?: unknown[] } | unknown[];
    const features = Array.isArray(data) ? data : (data as { features?: unknown[] }).features ?? [];
    return {
      floods: features,
      floodAreas: extractFloodAreas(features),
      closures: extractRoadClosures(features),
      meta: { ...base, status: 'live', retrievedAt: new Date().toISOString(), note: `${features.length} flood observation features (1-day layer).` },
    };
  } catch (err) {
    return { floods: [], floodAreas: [], closures: [], meta: { ...base, status: "unavailable", retrievedAt: new Date().toISOString(), note: `GISTDA request failed: ${String(err)}` } };
  }
}
