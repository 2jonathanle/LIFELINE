// NHSO medicine utilisation dataset (data.go.th dataset "drug-uc").
// Dataset page: https://data.go.th/en/dataset/drug-uc
//
// The dataset publishes AGGREGATED national utilisation (CSV resources via the
// data.go.th CKAN catalog). It is NOT facility-level inventory and must never be
// applied to an individual hospital's stock.
//
// Access status from this build environment (2026-11-28): data.go.th returned
// HTTP 403 (bot protection) to the sandbox, so no live resource was downloaded.
// The adapter supports (a) live CKAN resource download when reachable and
// (b) a manually downloaded CSV dropped at server/data/cache/drug-uc.csv.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata, SupplyEvent } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

const CACHE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cache');
const CKAN = 'https://data.go.th/api/3/action';
const DATASET = 'drug-uc';

export interface UtilisationRow {
  medicineId: string;
  medicineName: string;
  period: string; // reporting period as published (e.g. fiscal year)
  quantity?: number;
  unit?: string;
  geography: string; // 'national' aggregate unless the file says otherwise
  [k: string]: unknown;
}

/** Parse one CSV line of the NHSO drug-uc export into a consumption aggregate.
 *  Column positions follow the published data dictionary; unknown headers are
 *  mapped by name when present. */
export function parseUtilisationCsv(text: string, retrievedAt: string): SupplyEvent[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/["']/g, ''));
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const iId = col('medicine_id', 'drug_id', 'รหัสยา', 'id');
  const iName = col('medicine_name', 'drug_name', 'ชื่อยา', 'name');
  const iPeriod = col('period', 'year', 'ปี', 'fiscal_year');
  const iQty = col('quantity', 'amount', 'จำนวน', 'quantity_unit');
  const iUnit = col('unit', 'หน่วย');
  const events: SupplyEvent[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const id = iId >= 0 ? cells[iId] : '';
    const name = iName >= 0 ? cells[iName] : id;
    if (!id && !name) continue;
    const qty = iQty >= 0 ? Number(cells[iQty]) : NaN;
    events.push({
      id: `nhso-${name}-${iPeriod >= 0 ? cells[iPeriod] : 'na'}`.replace(/[^a-z0-9-]/gi, '_'),
      type: 'consumption',
      itemId: name || id,
      quantity: Number.isFinite(qty) ? qty : undefined,
      unit: iUnit >= 0 ? cells[iUnit] : undefined,
      period: iPeriod >= 0 ? cells[iPeriod] : undefined,
      source: 'NHSO medicine utilisation (data.go.th drug-uc)',
      sourceUrl: `https://data.go.th/en/dataset/${DATASET}`,
      retrievedAt,
      classification: 'historical',
      confidence: 'medium',
      note: 'NATIONAL AGGREGATE utilisation — never apply to an individual hospital inventory.',
    });
  }
  return events;
}

export async function fetchNhsoUtilisation(): Promise<{ events: SupplyEvent[]; meta: DataSourceMetadata }> {
  const base = {
    source: 'NHSO medicine utilisation (data.go.th drug-uc)',
    sourceUrl: `https://data.go.th/en/dataset/${DATASET}`,
    isSimulated: false,
  };
  const timeoutMs = fetchTimeoutMs();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const pkg = await (await fetch(`${CKAN}/package_show?id=${DATASET}`, { signal: ctrl.signal })).json() as {
      result?: { resources?: { url: string; format?: string; name?: string }[] };
    };
    clearTimeout(t);
    const csv = (pkg.result?.resources ?? []).find((r) => /csv/i.test(r.format ?? '') || /csv/i.test(r.url));
    if (!csv) throw new Error('no CSV resource listed');
    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), timeoutMs);
    const text = await (await fetch(csv.url, { signal: c2.signal })).text();
    clearTimeout(t2);
    const events = parseUtilisationCsv(text, new Date().toISOString());
    try {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(path.join(CACHE_DIR, 'drug-uc.csv'), text);
    } catch { /* best-effort */ }
    return { events, meta: { ...base, status: 'live', classification: 'historical', retrievedAt: new Date().toISOString(), note: `${events.length} national utilisation rows (aggregate only).` } };
  } catch (err) {
    return { events: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', retrievedAt: new Date().toISOString(), note: `data.go.th unreachable from this environment (${String(err)}). Drop a downloaded CSV at server/data/cache/drug-uc.csv to enable the cached path.` } };
  }
}

export async function loadNhsoCache(): Promise<{ events: SupplyEvent[]; meta: DataSourceMetadata }> {
  try {
    const text = await readFile(path.join(CACHE_DIR, 'drug-uc.csv'), 'utf8');
    return {
      events: parseUtilisationCsv(text, new Date().toISOString()),
      meta: { source: 'NHSO medicine utilisation (cached CSV)', sourceUrl: `https://data.go.th/en/dataset/${DATASET}`, status: 'cached', classification: 'historical', isSimulated: false, note: 'Cached national aggregate — not facility inventory.' },
    };
  } catch {
    return { events: [], meta: { source: 'NHSO medicine utilisation', sourceUrl: `https://data.go.th/en/dataset/${DATASET}`, status: 'unavailable', classification: 'unavailable', isSimulated: false, note: 'No cache present; data.go.th not reachable without browser session.' } };
  }
}
