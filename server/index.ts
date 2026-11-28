// ============================================================================
// LIFELINE backend — Express server owning the AUTHORITATIVE simulation state.
// Two operating modes over the SAME engine: "demo" (local Thailand dataset) and
// "real-world" (live Thai public datasets where accessible). Always Thailand.
// Run: npm run server   (default port 4000, override with PORT=...)
// ============================================================================
import express from 'express';
import cors from 'cors';
import { LogisticsEngine } from '../src/engine/index.ts';
import type { ItemId, OperatingMode, WorldState } from '../src/shared/types.ts';
import { thailandDemoWorld } from '../src/shared/region.ts';
import { loadRealWorldData } from './services/realWorld.ts';
import { buildRealWorldWorld, enhanceDemoWorld } from './worldBuilder.ts';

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
    speed: DEFAULT_SPEED, // 0 = paused (manual ticks only)
    timer: null as ReturnType<typeof setInterval> | null,
  };

  async function rebuildWorld(mode: OperatingMode, world?: WorldState): Promise<void> {
    box.mode = mode;
    const w = world ?? thailandDemoWorld();
    if (mode === 'demo') await enhanceDemoWorld(w); // real OSRM road table when reachable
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
      if (mode === 'demo') {
        await rebuildWorld('demo', thailandDemoWorld());
      } else {
        const data = await loadRealWorldData();
        await rebuildWorld('real-world', await buildRealWorldWorld(data));
      }
      return res.json({ ok: true, mode: box.mode, dataSources: box.engine.state.dataSources, state: statePayload() });
    } catch (err) {
      return res.status(500).json({ error: `failed to switch mode: ${String(err)}` });
    }
  });

  app.get('/api/real-world/data-sources', (_req, res) => {
    res.json({ mode: box.mode, dataSources: box.engine.state.dataSources });
  });

  /** Re-fetch external feeds (real-world mode); demo mode just reports its local sources. */
  app.post('/api/data/refresh', async (_req, res) => {
    try {
      if (box.mode === 'real-world') {
        const data = await loadRealWorldData();
        await rebuildWorld('real-world', await buildRealWorldWorld(data));
      } else {
        await rebuildWorld('demo', thailandDemoWorld());
      }
      res.json({ ok: true, mode: box.mode, dataSources: box.engine.state.dataSources });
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

  // ------------------------------------------------------------ scenarios (Thailand, Mae Hong Son)
  /** Scenario A: flood cuts Pai's road + severity-5 O- blood emergency at Pai Hospital. */
  app.post('/api/scenarios/flood-blood', (_req, res) => {
    box.engine.triggerFlood({ hospitalId: 'pai_hospital', cause: 'Flash flooding cuts the Pai valley road (Route 1095)' });
    box.engine.triggerEmergency({
      hospitalId: 'pai_hospital',
      item: 'blood_o_neg',
      units: 6,
      severity: 5,
      note: 'Mass-casualty incident at Pai Hospital; 6 units O- blood required immediately',
    });
    box.engine.tick(0.01); // process the dispatch queue immediately
    res.json({ ok: true, state: statePayload() });
  });

  /** Scenario B: activate the storm cell over the Pai corridor (reroutes active missions). */
  app.post('/api/scenarios/storm-cell', (_req, res) => {
    box.engine.activateStorm('storm_pai_corridor');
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
      if (box.mode === 'real-world') {
        const data = await loadRealWorldData();
        await rebuildWorld('real-world', await buildRealWorldWorld(data));
      } else {
        await rebuildWorld('demo', thailandDemoWorld());
      }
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
  start();
  app.listen(port, () => {
    console.log(`LIFELINE backend (Thailand / Mae Hong Son) listening on http://localhost:${port} — mode: demo, speed ${DEFAULT_SPEED}x`);
  });
}
