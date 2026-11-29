// ============================================================================
// LIFELINE backend — Express server owning the AUTHORITATIVE simulation state.
// Two operating modes over the SAME engine: "demo" (local Thailand dataset) and
// "real-world" (live Thai public datasets where accessible). Always Thailand.
// Run: npm run server   (default port 4000, override with PORT=...)
// ============================================================================
import express from 'express';
import cors from 'cors';
import { LogisticsEngine } from '../src/engine/index.ts';
import type { DataSourceMetadata, ItemId, NationalFacility, OperatingMode, WorldState } from '../src/shared/types.ts';
import { thailandDemoWorld } from '../src/shared/region.ts';
import { loadRealWorldData } from './services/realWorld.ts';
import {
  loadBundledDirectory,
  getDirectory, getUnverified,
  getDirectorySources,
  computeStats,
  queryDirectory,
  refreshFromOverpass,
} from './services/nationalFacilityService.ts';
import { buildRegionWorld } from './services/regionService.ts';
import { loadElevationGrid } from '../src/engine/terrain.ts';
import { assessFacility } from './services/vulnerabilityAssessment.ts';
import { PROVINCES } from './data/provinces.ts';
import type { FloodArea } from './services/floodAreas.ts';
import { refreshRoadTable } from './services/roadRouting.ts';
import { supplyChainView } from './services/distributionNetwork.ts';
import { fetchHcodeFacilities, loadHcodeCache } from './integrations/hcode.ts';
import { matchHcodeToOsm } from './services/hcodeMatching.ts';
import { fetchNhsoUtilisation, loadNhsoCache } from './integrations/nhso.ts';
import { fetchProcurement, loadProcurementCache } from './integrations/govSpending.ts';
import { dmsicAdapter } from './integrations/dmsic.ts';
import { applyGeneratedScenario } from './services/scenarioService.ts';
import { validateEmergency } from './validation.ts';
import { SCENARIO_PRESETS, type ScenarioPreset } from '../src/shared/types.ts';

// Short, configurable timeout for external feeds — the demo must never hang on them.
process.env.FETCH_TIMEOUT_MS ??= '6000';


const DEFAULT_SPEED = 5; // sim-minutes per real second
const MODES: OperatingMode[] = ['demo', 'real-world'];

export function createApp() {
  const app = express();
  // Local demo tool: only localhost dev origins may call the API cross-origin.
  app.use(cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // same-origin / curl
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
      return cb(null, false);
    },
  }));
  app.use(express.json());

  // Authoritative state lives here, on the server.
  const box = {
    engine: new LogisticsEngine(thailandDemoWorld()),
    mode: 'demo' as OperatingMode,
    region: 'Mae Hong Son',
    speed: DEFAULT_SPEED, // 0 = paused (manual ticks only)
    timer: null as ReturnType<typeof setInterval> | null,
    dirReady: loadBundledDirectory(), // nationwide directory, offline snapshot
    terrainReady: loadElevationGrid(), // bundled Mae Hong Son elevation grid (real DEM sampling)
    lastFloodAreas: null as FloodArea[] | null, // per-app state, never module-global
  };

  // Rebuild generation guard: only the newest rebuild may swap the live engine,
  // so overlapping mode/region requests can never corrupt or replace newer state.
  let rebuildGen = 0;

  /**
   * Fast path: build the operational world immediately from the bundled national
   * directory with clearly-labelled haversine road estimates, and swap it in.
   * In real-world mode, external feeds (weather/flood/OSM/OSRM) are loaded
   * asynchronously afterwards and applied when they arrive (enrichRealWorld).
   * Demo mode stays fully offline and deterministic — no external requests.
   */
  async function rebuildWorld(mode: OperatingMode, world?: WorldState, opts: { selectionSeed?: number } = {}): Promise<void> {
    const gen = ++rebuildGen;
    if (world) {
      if (gen === rebuildGen) box.engine = new LogisticsEngine(world);
      return;
    }
    await box.dirReady;
    await box.terrainReady;
    const w = await buildRegionWorld(box.region, mode, { deferRoads: true, selectionSeed: opts.selectionSeed }); // instant, haversine-labelled
    if (gen !== rebuildGen) return; // superseded by a newer request
    box.mode = mode;
    box.engine = new LogisticsEngine(w);
    if (mode === 'real-world') void enrichRealWorld(gen);
  }

  /** Background enrichment: real feeds with short timeouts, then re-swap if still current. */
  async function enrichRealWorld(gen: number): Promise<void> {
    try {
      const rw = await loadRealWorldData(box.region);
      if (gen !== rebuildGen) return;
      box.lastFloodAreas = rw.floodAreas ?? [];
      const w = await buildRegionWorld(box.region, 'real-world', {
        floodAreas: rw.floodAreas ?? [],
        closures: rw.closures ?? [],
        warnings: rw.warnings ?? [],
        wind: rw.weather ? { windKmh: rw.weather.windKmh, windFromDeg: rw.weather.windFromDeg } : undefined,
        dataSources: [...rw.dataSources],
        deferRoads: true, // real road times are patched in below, never blocking
      });
      if (gen !== rebuildGen) return;
      box.engine = new LogisticsEngine(w);
      // road times: patch the live world in the background (never blocking)
      void refreshRoadTable(box.engine.state.hubs, box.engine.state.hospitals, gen, () => rebuildGen);
    } catch {
      // feeds unavailable — the fast world already labels estimates honestly
    }
  }

  const statePayload = () => ({
    ...box.engine.getState(),
    supplyChain: supplyChainView(box.engine.state),
    events: box.engine.getEventLog(),
    predictions: box.engine.getPredictions(),
  });

  // ------------------------------------------------------------ meta
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'lifeline-backend', mode: box.mode, country: 'Thailand', simTimeMin: box.engine.state.timeMin, speed: box.speed });
  });

  // ------------------------------------------------------------ config / modes
  app.get('/api/config/mode', (_req, res) => {
    res.json({ mode: box.mode, country: 'Thailand', dataSources: box.engine.state.dataSources });
  });

  app.post('/api/config/mode', async (req, res) => {
    const mode = req.body?.mode;
    if (!MODES.includes(mode)) {
      return res.status(400).json({ error: `mode must be one of ${MODES.join(', ')}` });
    }
    try {
      await rebuildWorld(mode as OperatingMode);
      return res.json({ ok: true, mode: box.mode, region: box.region, dataSources: box.engine.state.dataSources, state: statePayload() });
    } catch (err) {
      return res.status(500).json({ error: `failed to switch mode: ${String(err)}` });
    }
  });

  app.get('/api/real-world/data-sources', (_req, res) => {
    res.json({ mode: box.mode, dataSources: box.engine.state.dataSources });
  });

  /** Re-fetch external feeds; demo mode just reports its local sources. */
  app.post('/api/data/refresh', async (_req, res) => {
    try {
      let overpassMeta: DataSourceMetadata | null = null;
      if (box.mode === 'real-world') {
        overpassMeta = await refreshFromOverpass(); // ONE bulk query, not per-facility
        await rebuildWorld('real-world');
      } else {
        await rebuildWorld('demo'); // offline: no external requests
      }
      res.json({ ok: true, mode: box.mode, directorySources: getDirectorySources(), overpass: overpassMeta, dataSources: box.engine.state.dataSources });
    } catch (err) {
      res.status(500).json({ error: `refresh failed: ${String(err)}` });
    }
  });

  // ------------------------------------------------------------ reads
  app.get('/api/state', (_req, res) => res.json(statePayload()));
  app.get('/api/facilities', (_req, res) => res.json({ facilities: box.engine.state.hospitals }));
  app.get('/api/hubs', (_req, res) => res.json({ hubs: box.engine.state.hubs }));
  app.get('/api/drones', (_req, res) => res.json({ drones: box.engine.state.drones }));
  app.get('/api/missions', (_req, res) => res.json({ missions: box.engine.state.missions }));
  app.get('/api/events', (_req, res) => res.json({ events: box.engine.getEventLog() }));
  app.get('/api/predictions', (_req, res) => res.json({ predictions: box.engine.getPredictions() }));

  // ------------------------------------------------------------ nationwide directory (paginated, no per-facility external calls)
  app.get('/api/regions', (_req, res) => res.json({ regions: PROVINCES.map((p) => ({ name: p.name, capital: p.capital })), defaultRegion: 'Mae Hong Son' }));
  app.get('/api/directory/stats', (_req, res) => res.json(computeStats()));
  app.get('/api/directory/provinces', (_req, res) => res.json({ byProvince: computeStats().byProvince }));
  app.get('/api/directory/facilities', (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const bbox = q.bbox ? (q.bbox.split(',').map(Number) as [number, number, number, number]) : undefined;
    if (bbox && bbox.some((n) => !Number.isFinite(n))) return res.status(400).json({ error: 'bbox must be minLng,minLat,maxLng,maxLat' });
    const layer = q.layer === 'unverified' || q.layer === 'all' ? q.layer : 'verified';
    const result = queryDirectory({
      province: q.province,
      q: q.q,
      category: q.category,
      ownership: q.ownership,
      hasCoords: q.hasCoords === undefined ? undefined : q.hasCoords === 'true',
      bbox,
      layer,
      includeSuspectedDuplicates: q.includeSuspectedDuplicates === 'true',
      page: Math.max(0, Number(q.page ?? 0)),
      pageSize: Math.min(500, Math.max(1, Number(q.pageSize ?? 50))),
    });
    res.json(result);
  });

  // ------------------------------------------------------------ region selection (operational pilot area)
  app.get('/api/config/region', (_req, res) => res.json({ region: box.region, mode: box.mode }));
  app.post('/api/config/region', async (req, res) => {
    const region = String(req.body?.region ?? '');
    if (!PROVINCES.some((p) => p.name === region)) {
      return res.status(400).json({ error: `region must be one of Thailand's 77 provinces`, regions: PROVINCES.map((p) => p.name) });
    }
    const prev = box.region;
    try {
      box.region = region; // rebuildWorld reads it; reverted on failure
      await rebuildWorld(box.mode);
      res.json({ ok: true, region: box.region, state: statePayload() });
    } catch (err) {
      box.region = prev;
      res.status(500).json({ error: `failed to switch region: ${String(err)}` });
    }
  });

  // ------------------------------------------------------------ dashboard + risk
  app.get('/api/dashboard/stats', (_req, res) => {
    const dir = computeStats();
    res.json({
      directory: dir,
      region: box.region,
      mode: box.mode,
      simulation: box.engine.state.stats,
      facilitiesInRegion: box.engine.state.hospitals.length,
      facilitiesInRegionTotal: queryDirectory({ province: box.region, page: 0, pageSize: 1 }).total,
      scenario: box.engine.state.scenario ?? null,
      dataSources: [...getDirectorySources(), ...box.engine.state.dataSources],
    });
  });

  app.get('/api/risk', (req, res) => {
    const province = String((req.query as { province?: string }).province ?? box.region);
    // page through the WHOLE province directory — never silently assess only the first 50
    const all: NationalFacility[] = [];
    let page = 0;
    let total = 0;
    for (;;) {
      const r = queryDirectory({ province, page, pageSize: 500 });
      total = r.total;
      all.push(...r.items);
      if (all.length >= r.total || r.items.length === 0) break;
      page++;
      if (page > 50) break; // hard safety cap: 25k records max
    }
    const assessments = all.map((f) =>
      assessFacility(f, {
        floodAreas: box.lastFloodAreas ?? [],
        warnings: box.engine.state.weather.warnings,
        roadImpact: f.coordinates ? box.engine.state.hospitals.find((h) => h.name === f.name)?.roadStatusByHub?.[box.engine.state.hubs[0]?.id] : undefined,
      }),
    );
    assessments.sort((a, b) => b.score - a.score);
    res.json({ province, count: assessments.length, totalInProvince: total, assessed: assessments.length, truncated: assessments.length < total, assessments });
  });

  // ------------------------------------------------------------ scenarios (Thailand, current region)
  /** Scenario A: flood cuts the most isolated facility's road + severity-5 O- blood emergency. */
  app.post('/api/scenarios/flood-blood', (_req, res) => {
    // most isolated facility actually present in the current region's world
    const hospitals = box.engine.state.hospitals;
    const target = [...hospitals].sort((a, b) => (b.isolationKm ?? 0) - (a.isolationKm ?? 0))[0]?.id;
    if (!target) return res.status(400).json({ error: 'no facility in region' });
    const name = box.engine.state.hospitals.find((h) => h.id === target)?.name ?? target;
    box.engine.triggerFlood({ hospitalId: target, cause: `Flash flooding cuts the road to ${name} (${box.region})` });
    box.engine.triggerEmergency({
      hospitalId: target,
      item: 'blood_o_neg',
      units: 6,
      severity: 5,
      note: `Mass-casualty incident at ${name}; 6 units O- blood required immediately (SIMULATED emergency)`,
    });
    box.engine.tick(0.01);
    res.json({ ok: true, state: statePayload() });
  });

  // ------------------------------------------------- seeded scenario engine
  /** Generate a fresh seeded scenario on a CLEAN world (reset + new seed). */
  app.post('/api/scenarios/generate', async (req, res) => {
    try {
      const preset = String(req.body?.preset ?? 'random') as ScenarioPreset;
      if (!SCENARIO_PRESETS.includes(preset)) {
        return res.status(400).json({ error: `preset must be one of ${SCENARIO_PRESETS.join(', ')}` });
      }
      const seed = req.body?.seed !== undefined ? Number(req.body.seed) : undefined;
      if (seed !== undefined && (!Number.isFinite(seed) || seed < 0)) {
        return res.status(400).json({ error: 'seed must be a non-negative number' });
      }
      // ONE seed drives both facility selection and scenario generation, so
      // REPLAY (which reuses scenario.seed for both) reproduces the exact start.
      const useSeed = seed ?? (Math.floor(Date.now() % 2147483647) >>> 0);
      await rebuildWorld(box.mode, undefined, { selectionSeed: useSeed }); // clean state + seeded facility selection
      const summary = applyGeneratedScenario(box.engine, preset, useSeed, box.region);
      res.json({ ok: true, ...summary, state: statePayload() });
    } catch (err) {
      res.status(500).json({ error: `scenario generation failed: ${String(err)}` });
    }
  });

  /** Replay the active scenario with its original seed on a clean world. */
  app.post('/api/scenarios/replay', async (req, res) => {
    try {
      const cur = box.engine.state.scenario;
      const preset = (cur?.requestedPreset ?? cur?.preset ?? 'random') as ScenarioPreset;
      const seed = cur?.seed ?? (req.body?.seed !== undefined ? Number(req.body.seed) : undefined);
      const useSeed = seed ?? (Math.floor(Date.now() % 2147483647) >>> 0);
      await rebuildWorld(box.mode, undefined, { selectionSeed: useSeed });
      const summary = applyGeneratedScenario(box.engine, preset, useSeed, box.region);
      res.json({ ok: true, replayed: true, ...summary, state: statePayload() });
    } catch (err) {
      res.status(500).json({ error: `replay failed: ${String(err)}` });
    }
  });

  /** Scenario B: activate the region's storm cell (reroutes active missions). */
  app.post('/api/scenarios/storm-cell', (_req, res) => {
    const storm = box.engine.state.weather.storms[0];
    if (!storm) return res.status(400).json({ error: 'no storm cell exists in the current region world' });
    box.engine.activateStorm(storm.id);
    res.json({ ok: true, state: statePayload() });
  });

  /** Generic scenario triggers (used by the individual dashboard buttons). */
  app.post('/api/scenarios/flood', (req, res) => {
    const { hospitalId, cause } = req.body ?? {};
    if (!hospitalId || !cause) return res.status(400).json({ error: 'hospitalId and cause are required' });
    box.engine.triggerFlood({ hospitalId, cause });
    res.json({ ok: true });
  });

  app.post('/api/scenarios/emergency', (req, res) => {
    const v = validateEmergency(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    box.engine.triggerEmergency(v.value);
    box.engine.tick(0.01);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ simulation control
  app.post('/api/predictions/run', (_req, res) => {
    box.engine.runPredictions();
    res.json({ predictions: box.engine.getPredictions() });
  });

  app.post('/api/simulation/tick', (req, res) => {
    const minutes = Number(req.body?.minutes ?? 1);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 10000) {
      return res.status(400).json({ error: 'minutes must be a number in (0, 10000]' });
    }
    box.engine.tick(minutes);
    res.json({ ok: true, state: statePayload() });
  });

  app.post('/api/simulation/speed', (req, res) => {
    const speed = Number(req.body?.speed ?? DEFAULT_SPEED);
    if (!Number.isFinite(speed) || speed < 0 || speed > 100) {
      return res.status(400).json({ error: 'speed must be a number in [0, 100] (0 = paused)' });
    }
    box.speed = speed;
    res.json({ ok: true, speed: box.speed });
  });

  app.post('/api/simulation/reset', async (_req, res) => {
    try {
      await rebuildWorld(box.mode);
      box.speed = DEFAULT_SPEED;
      res.json({ ok: true, state: statePayload() });
    } catch (err) {
      res.status(500).json({ error: `reset failed: ${String(err)}` });
    }
  });

  // ------------------------------------------- supply chain + matching + sources
  /** Multi-tier supply-chain view of the live world (tiers, stock, stockout risk). */
  app.get('/api/supply-chain', (_req, res) => {
    res.json({ region: box.region, nodes: supplyChainView(box.engine.state) });
  });

  /** HCODE ↔ OSM match report (live fetch when key configured, else cache, else unavailable). */
  app.get('/api/directory/matches', async (_req, res) => {
    const live = await fetchHcodeFacilities();
    const hcode = live.facilities.length ? live : await loadHcodeCache();
    const report = matchHcodeToOsm(hcode.facilities, [...getDirectory(), ...getUnverified()], new Date().toISOString(), hcode.meta);
    res.json(report);
  });

  /** Unified data-source transparency: every integration + its honest status/classification. */
  app.get('/api/data-sources', async (_req, res) => {
    const [nhso, egp, dmsic] = await Promise.all([
      fetchNhsoUtilisation().then((r) => (r.events.length ? r : loadNhsoCache())).catch(() => loadNhsoCache()),
      fetchProcurement({ maxPages: 3 }).then((r) => (r.events.length ? r : loadProcurementCache())).catch(() => loadProcurementCache()),
      dmsicAdapter.fetchInventory('').catch(() => ({ events: [], meta: { source: 'DMSIC / PHDB hospital inventory', status: 'unavailable' as const, classification: 'unavailable' as const, isSimulated: false } })),
    ]);
    res.json({
      directory: getDirectorySources(),
      simulation: box.engine.state.dataSources,
      supply: [nhso.meta, egp.meta, dmsic.meta],
      note: 'classification: real | historical | estimated | simulated | unavailable. Procurement contracts are historical events, never inventory.',
    });
  });

  // 404 + error handler
  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  });

  /** Start the server-side simulation clock. */
  function start() {
    if (box.timer) return;
    box.timer = setInterval(() => {
      if (box.speed > 0) box.engine.tick(0.1 * box.speed);
    }, 100);
  }
  function stop() {
    if (box.timer) clearInterval(box.timer);
    box.timer = null;
  }

  return { app, box, start, stop, statePayload };
}

// Run directly: `node server/index.ts`
const isMain = process.argv[1] ? process.argv[1].replace(/\\/g, '/').endsWith('server/index.ts') : false;
if (isMain) {
  const port = Number(process.env.PORT ?? 4000);
  const { app, start } = createApp();
  loadBundledDirectory().then(({ stats }) => {
    console.log(`National directory loaded: ${stats.totalMappedRecords} mapped records → ${stats.directoryRecords} verified directory (${stats.hospitals} hospitals, ${stats.clinics} clinics, ${stats.doctors} doctors), ${stats.unverifiedRecords} unverified-layer, ${stats.suspectedDuplicates} suspected duplicates, ${stats.provincesCovered} provinces`);
  });
  start();
  app.listen(port, () => {
    console.log(`LIFELINE backend (Thailand) listening on http://localhost:${port} — region: Mae Hong Son, mode: demo, speed ${DEFAULT_SPEED}x`);
  });
}
