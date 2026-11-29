// Real road routing via the public OSRM demo server (© OpenStreetMap
// contributors). Replaces the haversine*1.7 estimate when reachable; otherwise
// falls back to the estimate and labels it as such.
import type { DataSourceMetadata, Hospital, Hub, LngLat } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';

const OSRM = 'https://router.project-osrm.org/route/v1/driving';
const cache = new Map<string, number>();
// Public OSRM demo server policy: max ~1 request/second. Simple rate limiter.
let lastRequestAt = 0;
let queue: Promise<void> = Promise.resolve();
async function throttle(): Promise<void> {
  const run = queue.then(async () => {
    const wait = Math.max(0, 1000 - (Date.now() - lastRequestAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
  });
  queue = run;
  return run;
}

async function osrmMinutes(from: LngLat, to: LngLat, timeoutMs: number): Promise<number | null> {
  const key = `${from[0].toFixed(4)},${from[1].toFixed(4)}>${to[0].toFixed(4)},${to[1].toFixed(4)}`;
  if (cache.has(key)) return cache.get(key)!;
  await throttle();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${OSRM}/${from[0]},${from[1]};${to[0]},${to[1]}?overview=false`, {
      headers: { 'user-agent': 'LIFELINE-hackathon-demo/1.0' },
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = (await r.json()) as { code: string; routes?: { duration: number; distance: number }[] };
    if (d.code !== 'Ok' || !d.routes?.length) throw new Error(d.code);
    const minutes = d.routes[0].duration / 60;
    cache.set(key, minutes);
    return minutes;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Fill `roadMinutesByHub` on each facility from real OSRM routes hub->facility.
 * Returns provenance metadata for the data-source panel.
 *
 * Budgeted: at most OSRM_BUDGET requests and OSRM_BUDGET_TIMEOUT_MS overall,
 * still honouring the public server's 1 req/s policy. Anything not answered in
 * time keeps the clearly-labelled haversine estimate. Never throws.
 */
export async function buildRoadTable(hubs: Hub[], hospitals: Hospital[]): Promise<DataSourceMetadata> {
  return refreshRoadTable(hubs, hospitals, -1, () => -1, true);
}

/**
 * Refresh road minutes on LIVE hospital objects (in-place patch), with a request
 * budget + overall deadline. `isCurrent` lets the caller abandon stale work when
 * a newer rebuild superseded this one. Haversine labels are set immediately.
 */
export async function refreshRoadTable(
  hubs: Hub[],
  hospitals: Hospital[],
  _gen: number,
  isCurrent: () => number,
  awaitAll = false,
): Promise<DataSourceMetadata> {
  const perReqTimeout = Math.min(4000, fetchTimeoutMs());
  const budget = Math.max(0, Number(process.env.OSRM_BUDGET ?? 12));
  const deadline = Date.now() + Number(process.env.OSRM_BUDGET_TIMEOUT_MS ?? 9000);
  let requests = 0;
  let live = 0;
  let failed = 0;
  for (const h of hospitals) {
    h.roadMinutesByHub = {};
    h.roadEstimateSource = 'haversine-estimate'; // labelled estimate until OSRM answers
  }
  const pairs: [Hub, Hospital][] = [];
  for (const h of hospitals) for (const hub of hubs) pairs.push([hub, h]);
  const work = async () => {
    for (const [hub, h] of pairs) {
      if (isCurrent() !== _gen) return meta();
      if (requests >= budget || Date.now() > deadline) break;
      requests++;
      const m = await osrmMinutes(hub.coordinates, h.coordinates, perReqTimeout);
      if (isCurrent() !== _gen) return meta();
      if (m !== null) {
        h.roadMinutesByHub![hub.id] = m;
        live++;
        if (Object.keys(h.roadMinutesByHub!).length === hubs.length) h.roadEstimateSource = 'osrm-live';
      } else failed++;
    }
  };
  const meta = (): DataSourceMetadata => ({
    source: 'OpenStreetMap road network via public OSRM router (router.project-osrm.org)',
    sourceUrl: OSRM,
    retrievedAt: new Date().toISOString(),
    status: live > 0 ? 'live' : 'unavailable',
    isSimulated: false,
    note:
      live > 0
        ? `${live}/${pairs.length} real hub→facility road durations (driving, 1 req/s budget). Rest are labelled haversine estimates.`
        : 'OSRM unavailable/over budget — road times are haversine×1.7 estimates, labelled as such.',
  });
  if (process.env.OSRM_DISABLED === '1') return meta();
  if (awaitAll) await work();
  else void work();
  return meta();
}
