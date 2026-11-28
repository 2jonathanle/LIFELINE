// ============================================================================
// LIFELINE backend — Express server owning the AUTHORITATIVE simulation state.
// Two operating modes over the SAME engine: "demo" (local Thailand dataset) and
// "real-world" (live Thai public datasets where accessible). Always Thailand.
// Run: npm run server   (default port 4000, override with PORT=...)
// ============================================================================
import express from 'express';
import cors from 'cors';
import { LogisticsEngine } from '../src/engine/index.ts';
import type { DataSourceMetadata, ItemId, OperatingMode, WorldState } from '../src/shared/types.ts';
import { thailandDemoWorld } from '../src/shared/region.ts';
import { loadRealWorldData } from './services/realWorld.ts';
import { buildRealWorldWorld, enhanceDemoWorld } from './worldBuilder.ts';
import {
  loadBundledDirectory,
  getDirectory,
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

let lastFloodAreas: FloodArea[] | null = null;

const DEFAULT_SPEED = 5; // sim-minutes per real second
const MODES: OperatingMode[] = ['demo', 'real-world'];

export function createApp() {
  const app = express();
  app.use(cors());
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
  };

  async function rebuildWorld(mode: OperatingMode, world?: WorldState): Promise<void> {
    box.mode = mode;
    if (world) {
      box.engine = new LogisticsEngine(world);
      return;
    }
    await box.dirReady;
    await box.terrainReady;
    // build the simulation world for the selected region from the directory
    const rw = mode === 'real-world' ? await loadRealWorldData() : null;
    lastFloodAreas = rw?.floodAreas ?? [];
    const w = await buildRegionWorld(box.region, mode, {
      floodAreas: rw?.floodAreas ?? [],
      closures: rw?.closures ?? [],
      warnings: rw?.warnings ?? [],
      wind: rw?.weather ? { windKmh: rw.weather.windKmh, windFromDeg: rw.weather.windFromDeg } : undefined,
      dataSources: rw ? [...rw.dataSources] : undefined,
    });
    if (mode === 'demo') await enhanceDemoWorld(w);
    box.engine = new LogisticsEngine(w);
  }

  const statePayload = () => ({
    ...box.engine.getState(),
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
        await rebuildWorld('demo');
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
    try {
      box.region = region;
      await rebuildWorld(box.mode);
      res.json({ ok: true, region: box.region, state: statePayload() });
    } catch (err) {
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
      dataSources: [...getDirectorySources(), ...box.engine.state.dataSources],
    });
  });

  app.get('/api/risk', (req, res) => {
    const province = String((req.query as { province?: string }).province ?? box.region);
    const facilities = queryDirectory({ province, page: 0, pageSize: 50 }).items;
    const assessments = facilities.map((f) =>
      assessFacility(f, {
        floodAreas: lastFloodAreas ?? [],
        warnings: box.engine.state.weather.warnings,
        roadImpact: f.coordinates ? box.engine.state.hospitals.find((h) => h.name === f.name)?.roadStatusByHub?.[box.engine.state.hubs[0]?.id] : undefined,
      }),
    );
    assessments.sort((a, b) => b.score - a.score);
    res.json({ province, count: assessments.length, assessments });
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

  /** Scenario B: activate the region's storm cell (reroutes active missions). */
  app.post('/api/scenarios/storm-cell', (_req, res) => {
    const storm = box.engine.state.weather.storms[0];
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
    const { hospitalId, item, units, severity, note } = req.body ?? {};
    if (!hospitalId || !item || !units || !severity) {
      return res.status(400).json({ error: 'hospitalId, item, units and severity are required' });
    }
    box.engine.triggerEmergency({ hospitalId, item: item as ItemId, units, severity, note });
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
