# LIFELINE — engine API for Person 1 (visualisation)

Person 2 owns `src/shared/**` and `src/engine/**`. Person 1 owns the map UI in
`src/app/**`. **Do not edit each other's files** — talk through the contract below.

All engine code is dependency-free TypeScript (runs in the browser via Vite and
headlessly via Node 26's native TS support: `npm run sim`, `npm test`).

## The shared contract (`src/shared/types.ts`)

```ts
Hospital { id, name, coordinates: [lng, lat], kind, inventory, urgency, roadAccess }
Hub      { id, name, coordinates, inventory }            // drone distribution centre
Drone    { id, name, homeHubId, coordinates, battery, payload, range, cruiseSpeedKmh, status, currentMissionId }
Mission  { id, droneId, hospitalId, originHubId, supplies, route, routeDistanceKm, etaMinutes, status, priority, kind, note, createdAtMin, deliveredAtMin }
WorldState { timeMin, hospitals, hubs, drones, missions, weather, explanations, stats }
```

`inventory` is `Record<ItemId, { units, consumptionPerHour, reorderPoint }>`.
`ItemId`: `blood_o_neg | blood_o_pos | antivenom | insulin | oxytocin | iv_fluids | tourniquet | morphine`.

## Wiring the engine into the UI (React example)

```tsx
import { useEffect, useState } from 'react';
import { LogisticsEngine, type WorldState, type EngineEvent } from '../engine/index.ts';

const engine = new LogisticsEngine(); // or inject your own seeded WorldState

export function useLifeline(tickMs = 100, simMinPerTick = 1) {
  const [state, setState] = useState<WorldState>(engine.getState());
  const [events, setEvents] = useState<EngineEvent[]>([]);
  useEffect(() => {
    const unsub = engine.subscribe((e) => setEvents((prev) => [...prev.slice(-49), e]));
    const id = setInterval(() => {
      engine.tick(simMinPerTick);
      setState(engine.getState()); // mutated in place; new top-level ref each tick is fine for React if you copy
    }, tickMs);
    return () => { unsub(); clearInterval(id); };
  }, []);
  return { state, events, engine };
}
```

Note: the engine mutates `state` in place and returns the same object from
`getState()`. For React, spread a shallow copy when setting state
(`setState({ ...engine.getState() })`) — the placeholder in `src/app/App.tsx`
shows this.

## What to render

- **Map (MapLibre GL)**: hubs + hospitals as symbol layers; drones as animated
  markers interpolated between ticks (or call `engine.tick(0.1)` per frame for
  smooth motion). `mission.route` is a `LngLat[]` polyline — draw it as a line
  layer per active mission; it updates in place on `reroute` events.
- **Side panel**: per-hospital inventory bars with `consumptionPerHour` burn
  and predicted stockout (`hoursLeft = units / consumptionPerHour`); `urgency`
  drives a colour scale.
- **Mission list**: `status`, `etaMinutes` (live), `priority`, `kind`
  (emergency = red, predictive = blue), `supplies`.
- **Event feed / notification panel**: subscribe to events — `emergency_declared`,
  `road_closed`, `storm_activated`, `shortage_predicted`, `mission_dispatched`,
  `reroute`, `mission_diverted`, `delivered`, `drone_returned`.
- **AI analyst panel**: `state.explanations` — every decision with headline +
  bullets. `analyst.polishWithLLM()` can optionally rephrase via Anthropic if
  `ANTHROPIC_API_KEY` is set; deterministic fallback otherwise.
- **Weather**: `state.weather.storms` — draw active storm cells as circles
  (center + radiusKm).

## Demo triggers (for the live pitch)

```ts
engine.triggerFlood({ hospitalId: 'pai_hospital', cause: 'Flooding cuts the Pai valley road (Route 1095)' });
engine.triggerEmergency({ hospitalId: 'pai_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'Mass-casualty incident at Pai Hospital' });
engine.activateStorm('storm_pai_corridor'); // mid-flight, forces a reroute
```

`npm run sim` runs this exact scenario headlessly and prints the timeline —
use it to rehearse.

## Files

```
src/shared/types.ts     contract (both own, change only together)
src/shared/region.ts    seed world (Person 2)
src/engine/             Person 2: geo, weather, inventory, dispatch, analyst, engine
src/demo/run.ts         headless demo (Person 2)
test/engine.test.ts     engine tests: npm test (Person 2)
src/app/                Person 1: replace placeholder with the MapLibre command centre
```

Everything is simulated — label it as such in the UI.
