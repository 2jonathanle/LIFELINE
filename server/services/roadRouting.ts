// Real road routing via the public OSRM demo server (© OpenStreetMap
// contributors). Replaces the haversine*1.7 estimate when reachable; otherwise
// falls back to the estimate and labels it as such.
import type { DataSourceMetadata, Hospital, Hub, LngLat } from '../../src/shared/types.ts';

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
 */
export async function buildRoadTable(hubs: Hub[], hospitals: Hospital[]): Promise<DataSourceMetadata> {
  const timeoutMs = Number(process.env.FETCH_TIMEOUT_MS ?? 8000);
  let live = 0;
  let failed = 0;
  if (process.env.OSRM_DISABLED === '1') {
    // tests / offline: label the estimate honestly, no requests
    for (const h of hospitals) h.roadEstimateSource = 'haversine-estimate';
    return {
      source: 'OpenStreetMap road network via public OSRM router (router.project-osrm.org)',
      sourceUrl: OSRM,
      status: 'unavailable',
      isSimulated: false,
      note: 'OSRM disabled (OSRM_DISABLED=1) — road times are haversine×1.7 estimates, labelled as such.',
    };
  }
  await Promise.all(
    hospitals.map(async (h) => {
      h.roadMinutesByHub = {};
      for (const hub of hubs) {
        const m = await osrmMinutes(hub.coordinates, h.coordinates, timeoutMs);
        if (m !== null) {
          h.roadMinutesByHub[hub.id] = m;
          live++;
        } else {
          failed++;
        }
      }
      if (live > 0 && failed === 0) h.roadEstimateSource = 'osrm-live';
      else if (live > 0) h.roadEstimateSource = 'osrm-live'; // partial: engine falls back per-hub
      else h.roadEstimateSource = 'haversine-estimate';
    }),
  );
  return {
    source: 'OpenStreetMap road network via public OSRM router (router.project-osrm.org)',
    sourceUrl: OSRM,
    retrievedAt: new Date().toISOString(),
    status: live > 0 ? 'live' : 'unavailable',
    isSimulated: false,
    note:
      live > 0
        ? `${live} real hub→facility road durations (driving). Drone-vs-road time savings use these.`
        : 'OSRM unreachable — road times are haversine×1.7 estimates, labelled as such.',
  };
}
