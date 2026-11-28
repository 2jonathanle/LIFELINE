# LIFELINE backend API contract (for Person 1 / frontend)

Backend: Express + TypeScript, authoritative simulation state lives **server-side**.
Operating country is always **Thailand** (pilot region: Mae Hong Son Province).

Start it independently of the frontend:

```bash
npm run server        # http://localhost:4000  (PORT=... to change)
```

In dev, Vite proxies `/api/*` → `http://localhost:4000` (see `vite.config.ts`), so the
frontend just calls relative `/api/...` paths. CORS is also enabled server-side.

The server runs its own simulation clock (default 5 sim-minutes per real second;
`POST /api/simulation/speed {"speed": 0}` pauses it for manual ticking). The frontend
only **reads** state (poll `GET /api/state` every ~200 ms) and **triggers** scenarios.

## Operating modes (same engine, different data inputs)

| Mode | Data | Use |
|---|---|---|
| `demo` (default) | Local Thailand dataset: real OSM-verified facility coordinates + explicitly simulated inventory/drones/weather/emergencies. Works offline, deterministic. Real OSRM road distances are fetched when reachable, else labelled `haversine-estimate`. | Hackathon presentation |
| `real-world` | Live Thai public datasets where accessible: OSM facilities (no key), **OSRM real road routing** (no key), TMD weather + warnings, GISTDA flood polygons, MOPH registry (need API keys — see env vars). Real flood polygons set `roadAccess=false` on facilities inside them; high-severity TMD warnings over a province **hold missions** (`mission_held` event). Inventory/drones/missions stay simulated and labelled. Unavailable feeds are reported honestly, never silently replaced with demo data. | Exploring real Thai data |

Mode + provenance are owned by the backend and exposed in `/api/state` as
`mode` and `dataSources: DataSourceMetadata[]` (`status: live | cached | stale |
simulated | unavailable`, `isSimulated`, `retrievedAt`, `observedAt`).

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | `{ ok, service, simTimeMin, speed }` |
| GET | `/api/state` | **Everything the dashboard needs**: full `WorldState` + `events` (recent log) + `predictions` |
| GET | `/api/facilities` | `{ facilities: Hospital[] }` |
| GET | `/api/hubs` | `{ hubs: Hub[] }` |
| GET | `/api/drones` | `{ drones: Drone[] }` |
| GET | `/api/missions` | `{ missions: Mission[] }` |
| GET | `/api/events` | `{ events: EngineEvent[] }` |
| GET | `/api/predictions` | `{ predictions: Prediction[] }` |
| POST | `/api/scenarios/flood-blood` | Scenario A: flood cuts Pai Hospital road + severity-5 O− blood emergency, auto-dispatched |
| POST | `/api/scenarios/storm-cell` | Scenario B: activate the Pai corridor storm cell (active missions reroute) |
| POST | `/api/scenarios/flood` | `{ hospitalId, cause }` |
| POST | `/api/scenarios/emergency` | `{ hospitalId, item, units, severity, note? }` |
| POST | `/api/predictions/run` | Run the predictive shortage sweep now → `{ predictions }` |
| POST | `/api/simulation/tick` | `{ minutes }` advance the sim manually → returns fresh state |
| POST | `/api/simulation/speed` | `{ speed }` sim-minutes per real second (0 = paused) |
| POST | `/api/simulation/reset` | Fresh world, reproducible demo |

Errors: `400` with `{ error }` on bad input, `404` on unknown routes, `500` on server faults.

## `GET /api/state` response shape

```jsonc
{
  "timeMin": 41.5,               // simulated clock
  "hospitals": [ /* Hospital: id, name, coordinates [lng,lat], kind, inventory, urgency, roadAccess */ ],
  "hubs":      [ /* Hub: id, name, coordinates, inventory */ ],
  "drones":    [ /* Drone: id, name, homeHubId, coordinates, battery, payload, range, cruiseSpeedKmh, status, currentMissionId */ ],
  "missions":  [ /* Mission: id, droneId, hospitalId, originHubId, supplies, route (LngLat[]), routeDistanceKm, etaMinutes, status, priority, kind, note, createdAtMin, deliveredAtMin */ ],
  "weather":   { "windKmh": 14, "windFromDeg": 315, "storms": [ { id, label, center, radiusKm, windKmh, active } ] },
  "explanations": [ /* AI-analyst decision log: { id, atMin, headline, bullets[] } */ ],
  "stats":     { "missionsDispatched": 2, "deliveriesCompleted": 0, "predictiveDispatches": 1, "totalTimeSavedMin": 0 },
  "events":    [ /* EngineEvent union — feed the notification panel */ ],
  "predictions": [ /* { hospitalId, item, currentStock, hoursUntilStockout, riskLevel, recommendedQty, explanation } */ ]
}
```

`inventory` entries: `{ units, consumptionPerHour, reorderPoint }` per
`ItemId` (`blood_o_neg | blood_o_pos | antivenom | insulin | oxytocin | iv_fluids | tourniquet | morphine`).

## Connecting the frontend (already done in `src/app/`)

- `src/app/hooks/useEngine.ts` → `useBackendState()` polls `GET /api/state` and
  returns `{ state, events }` — same shape the components always consumed.
- `src/app/api.ts` → `backend` client used by the scenario buttons:
  `backend.triggerFlood(...)`, `backend.triggerEmergency(...)`,
  `backend.activateStorm()`, plus `setSpeed` / `reset`.
- Map rendering is unchanged: drone markers from `state.drones[].coordinates`,
  mission polylines from `mission.route`, storms as circles from `weather.storms`.
- Drone animation: poll at 200 ms while the server clock runs — coordinates
  advance progressively (the drone never jumps).

## Demo flow over the API

```bash
curl -X POST localhost:4000/api/scenarios/flood-blood   # emergency dispatched (Pai Hospital, Thailand)
curl -X POST localhost:4000/api/scenarios/storm-cell    # mid-flight reroute
curl localhost:4000/api/state                            # watch drone coords + ETA change
curl -X POST localhost:4000/api/config/mode -H 'content-type: application/json' -d '{"mode":"real-world"}'
curl localhost:4000/api/real-world/data-sources          # per-feed live/cached/unavailable status
curl -X POST localhost:4000/api/simulation/reset        # reproducible reset
```

## Environment variables (real-world mode) — secrets stay OUT of the repo

**Never commit API keys.** Put them in a local `.env` file (gitignored; see
`.env.example`). The backend loads it via `node --env-file-if-exists=.env`, so
`npm run server` picks it up automatically. If a key is ever pasted into chat or
shared, rotate it at the provider — treat it as compromised.

```bash
cp .env.example .env   # then fill in values locally; .env is gitignored
npm run server
```

| Var | Source | Without it |
|---|---|---|
| `GISTDA_API_KEY` | GISTDA disaster open API (disaster.gistda.or.th) | flood feed `unavailable` |
| `GISTDA_API_PATH` | exact flood endpoint path from your GISTDA open-api docs (default `/flood/1day`) | default path |
| `TMD_CLIENT_ID` / `TMD_CLIENT_SECRET` | Thailand Meteorological Department OAuth (data.tmd.go.th, free registration) | weather + warnings `unavailable` |
| `MOPH_API_KEY` | MOPH open data / HCODE (opendata.moph.go.th) | facility registry `unavailable` (OSM used instead) |
| `PORT` | backend port (default 4000) | — |
| `FETCH_TIMEOUT_MS` | external fetch timeout | 15000 |

Facility geography is real (OpenStreetMap, © ODbL). Road times are real OSRM driving
durations when the router is reachable (`roadEstimateSource: "osrm-live"` on each
facility, `roadMinutesByHub` per hub), otherwise haversine×1.7 estimates labelled
`"haversine-estimate"`. Aircraft, inventories, weather thresholds, emergencies and
timings are simulated unless a live feed above is configured.
