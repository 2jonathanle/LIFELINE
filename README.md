# LIFELINE — intelligent medical logistics network (Thailand)

What if your chances of surviving a medical emergency depended entirely on your
postcode? LIFELINE is an intelligent aerial logistics network that **anticipates**
medical shortages and autonomously coordinates emergency supply deliveries to
isolated communities — a Palantir-style command centre for a simulated fleet of
medical delivery drones.

**Operating country: Thailand** — pilot region Mae Hong Son Province, switchable to
any of Thailand's 77 provinces (`POST /api/config/region`). A **nationwide healthcare
directory** (5,844 mapped OSM records → 5,064 verified named facilities incl. 1,709
hospitals, coordinates polygon-validated, plus a 780-record unverified data-quality
layer) backs a clustered national map explorer via paginated `/api/directory/*`
endpoints — independent of the simulation region. Facility names/coordinates are real; hubs are hypothetical; inventories,
drones, weather and emergencies are **simulated** and labelled as such.
Real deployment would require validated flight planning and aviation approvals.

## Two operating modes (same engine, different data)

- **DEMO** (default): local Thailand dataset, works offline, deterministic.
- **REAL-WORLD DATA**: live Thai public feeds where accessible — OSM facilities
  (no key), TMD weather / GISTDA floods / MOPH registry (need API keys, see
  `docs/API.md`). Unavailable feeds are shown honestly with status
  `live/cached/stale/unavailable`; simulated layers are labelled `simulated`.
  Switch in the UI header or `POST /api/config/mode {"mode":"real-world"}`.

## Run it

Backend and frontend run **independently** — the backend owns the authoritative
simulation state, the frontend polls it over REST:

```bash
npm install
npm run server  # backend API on http://localhost:4000  (authoritative sim state)
npm run dev     # command-centre UI on http://localhost:5173 (proxies /api -> :4000)
npm run sim     # headless demo of the full emergency scenario (no UI needed)
npm test        # engine + API test suite (node --test)
```

Open http://localhost:5173 with the backend running. See `docs/API.md` for the
full API contract.

## Demo script (UI)

1. Watch the network run autonomously — the predictive layer dispatches insulin
   to Mae La Noi Hospital before anyone calls (see the event feed / AI analyst panel).
2. Press **🚨 Flood + blood emergency** — the most isolated facility in the current
   region loses road access, a severity-5 O− blood request hits, and the engine
   selects a drone, checks payload/range/battery-with-reserve, and dispatches.
3. Press **⛈ Activate storm cell** mid-flight — the drone reroutes around the
   no-fly zone live.
4. Watch delivery, ETA, battery and time saved vs road in the panels.

## Architecture

```
server/        Express backend: authoritative simulation state + REST API (npm run server)
src/shared/    data contract (Hospital / Hub / Drone / Mission / WorldState) + seed region
src/engine/    logistics intelligence used BY the backend: geo, weather, inventory
               prediction, dispatch optimisation, simulator, decision explanations
src/app/       command-centre UI: MapLibre map + live panels, polls GET /api/state
src/demo/      headless scenario runner (npm run sim)
test/          engine + API tests (npm test)
docs/API.md    backend REST contract for the frontend
DATA_SOURCES.md  credibility register: every source, its access status, classification
docs/ENGINE_API.md   engine integration notes
```

The engine is deterministic TypeScript with zero runtime dependencies, so it
runs identically in the browser and in Node.
