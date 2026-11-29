// Thailand Government Spending (DGA "govspendingdelta") procurement API.
// Documentation portal: https://govspendingdelta.data.go.th/doc-api
// API base:           https://api-govspending.data.go.th/api/
// Registration:       https://opend.data.go.th/register_api  (GOVSPEND_API_KEY)
//
// Documented endpoint families: EGP-CONTRACT, EGP-CONTRACT-SUBMIT, EGP-DEPT,
// EGP-SUBDEPT, EGP-SUMMARYCONTRACT, EGP-WINNER.
//
// CRITICAL DATA RULE: a procurement contract is NOT evidence of delivery or of
// stock entering a hospital. Contracts are ingested as `procurement` SupplyEvents
// carrying value and (only when published) quantity — never as inventory.
//
// Access status from this build environment (2026-11-28): doc portal reachable
// (HTTP 200); api-govspending.data.go.th answered 404 for unauthenticated probes
// and opend.data.go.th returned "Access Denied" to the sandbox, so no live
// records were acquired without a key. Cache drop-in: server/data/cache/egp-contracts.json
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSourceMetadata, SupplyEvent } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

const CACHE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cache');
const API = 'https://api-govspending.data.go.th/api';

export interface ProcurementRaw {
  contract_no?: string; project_id?: string;
  subject?: string; winner?: string; winner_name?: string;
  dept?: string; dept_name?: string; subdept?: string;
  contract_date?: string; start_date?: string; end_date?: string;
  amount?: number; contract_amount?: number; budget?: number;
  quantity?: number; unit?: string;
  [k: string]: unknown;
}

/** Normalise one raw EGP contract row into a procurement SupplyEvent. */
export function toProcurementEvent(raw: ProcurementRaw, retrievedAt: string): SupplyEvent {
  const qty = Number(raw.quantity);
  const amount = Number(raw.amount ?? raw.contract_amount ?? raw.budget);
  return {
    id: `egp-${String(raw.contract_no ?? raw.project_id ?? Math.random()).replace(/[^a-z0-9]/gi, '_')}`,
    type: 'procurement',
    itemId: String(raw.subject ?? 'unspecified').slice(0, 200),
    quantity: Number.isFinite(qty) && qty > 0 ? qty : undefined, // only when actually published
    unit: raw.unit as string | undefined,
    valueThb: Number.isFinite(amount) ? amount : undefined, // value is NOT a quantity
    occurredAt: (raw.contract_date ?? raw.start_date) as string | undefined,
    period: raw.contract_date ? String(raw.contract_date).slice(0, 4) : undefined,
    source: 'DGA Thailand Government Spending (EGP)',
    sourceUrl: 'https://govspendingdelta.data.go.th/doc-api',
    retrievedAt,
    classification: 'historical', // procurement history, not current stock
    confidence: 'high',
    note: 'Procurement contract — NOT proof of delivery or of hospital inventory.',
  };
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
  const d = data as Record<string, unknown>;
  for (const k of ['result', 'data', 'rows']) if (Array.isArray(d[k])) return d[k] as Record<string, unknown>[];
  return [];
}

/** Fetch pharmaceutical/medical procurement contracts for a department filter. */
export async function fetchProcurement(opts: { keyword?: string; maxPages?: number } = {}): Promise<{ events: SupplyEvent[]; meta: DataSourceMetadata }> {
  const key = process.env.GOVSPEND_API_KEY;
  const base = {
    source: 'DGA Thailand Government Spending — EGP procurement API',
    sourceUrl: 'https://govspendingdelta.data.go.th/doc-api',
    isSimulated: false,
  };
  if (!key) {
    return { events: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', note: 'No GOVSPEND_API_KEY (register: https://opend.data.go.th/register_api). Contracts are not treated as deliveries.' } };
  }
  const timeoutMs = fetchTimeoutMs();
  const kw = encodeURIComponent(opts.keyword ?? 'ยา'); // default search: medicines
  const events: SupplyEvent[] = [];
  try {
    for (let page = 1; page <= (opts.maxPages ?? 20); page++) {
      const data = await fetchJson(`${API}/EGP-CONTRACT?api_key=${key}&keyword=${kw}&page=${page}`, key, timeoutMs);
      const list = asList(data);
      for (const raw of list) events.push(toProcurementEvent(raw as ProcurementRaw, new Date().toISOString()));
      if (list.length < 50) break;
    }
    try {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(path.join(CACHE_DIR, 'egp-contracts.json'), JSON.stringify({ data: events, retrievedAt: new Date().toISOString() }, null, 2));
    } catch { /* best-effort */ }
    return { events, meta: { ...base, status: 'live', classification: 'historical', retrievedAt: new Date().toISOString(), note: `${events.length} procurement contract records (keyword filter). Historical — not inventory.` } };
  } catch (err) {
    return { events: [], meta: { ...base, status: 'unavailable', classification: 'unavailable', retrievedAt: new Date().toISOString(), note: `EGP request failed: ${String(err)}` } };
  }
}

/** Cached / manually dropped EGP export. */
export async function loadProcurementCache(): Promise<{ events: SupplyEvent[]; meta: DataSourceMetadata }> {
  try {
    const raw = JSON.parse(await readFile(path.join(CACHE_DIR, 'egp-contracts.json'), 'utf8')) as { data?: unknown; retrievedAt?: string };
    const list = Array.isArray(raw.data) ? (raw.data as ProcurementRaw[]) : [];
    return {
      events: list.map((r) => toProcurementEvent(r, raw.retrievedAt ?? new Date().toISOString())),
      meta: { source: 'DGA EGP procurement (cached export)', sourceUrl: 'https://govspendingdelta.data.go.th/doc-api', status: 'cached', classification: 'historical', isSimulated: false, retrievedAt: raw.retrievedAt, note: `${list.length} cached contract records. Historical — not inventory.` },
    };
  } catch {
    return { events: [], meta: { source: 'DGA EGP procurement', sourceUrl: 'https://govspendingdelta.data.go.th/doc-api', status: 'unavailable', classification: 'unavailable', isSimulated: false, note: 'No cache and no GOVSPEND_API_KEY.' } };
  }
}
