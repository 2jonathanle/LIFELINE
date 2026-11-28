# LIFELINE — intelligent medical logistics network (simulated)

What if your chances of surviving a medical emergency depended entirely on your
postcode? LIFELINE is an intelligent aerial logistics network that **anticipates**
medical shortages and autonomously coordinates emergency supply deliveries to
isolated communities — a Palantir-style command centre for a simulated fleet of
medical delivery drones.

> All aircraft, inventories, weather constraints and delivery times are
> **simulated**. Real deployment would require validated flight planning and
> aviation approvals.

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
   to Hushe Clinic before anyone calls (see the event feed / AI analyst panel).
2. Press **🚨 Flood + blood emergency @ Khaplu** — road access is cut, a
   severity-5 O− blood request hits, and the engine selects a drone, checks
   payload/range/battery-with-reserve, and dispatches.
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
docs/ENGINE_API.md   engine integration notes
```

The engine is deterministic TypeScript with zero runtime dependencies, so it
runs identically in the browser and in Node.
