// Seeded scenario generation (pure — no engine state mutated here).
//
// A scenario = seed-dependent INITIAL CONDITIONS (simulated stock, drone
// availability, simulated weather) + a schedule of SIMULATED operational events
// (emergencies, storm, flood) applied to the real simulation engine.
// Same seed + same real inputs → identical spec. Real-world data (facility
// coordinates, boundaries, specs, live weather observations) is NEVER randomised.
import type {
  Hospital, Hub, ItemId, ScenarioPreset, ScenarioSpec, ScheduledScenarioEvent,
  InitialConditions, StockLevel,
} from '../shared/types.ts';
import { CATALOG } from './inventory.ts';
import { mulberry32, rngInt, rngPick, rngRange, seedFromString, type Rng } from './rng.ts';
import { BLOOD_TYPES, allocateCompatibleBlood, compatibleBloodUnitsAtHubs, type BloodType } from './blood.ts';

export interface ScenarioInputs {
  facilities: (Pick<Hospital, 'id' | 'name' | 'isolationKm'> & { inventory?: Record<ItemId, StockLevel> })[];
  hubs: Pick<Hub, 'id' | 'inventory'>[];
  drones?: { id: string }[];
  stormId?: string;
}

const ROUTINE_ITEMS: ItemId[] = ['iv_fluids', 'insulin', 'oxytocin', 'tourniquet', 'morphine', 'antivenom'];
const CRITICAL_ITEMS: ItemId[] = ['blood_o_neg', 'blood_o_pos', 'antivenom'];
const ALL_ITEMS = Object.keys(CATALOG) as ItemId[];

function emergencyEvent(
  rng: Rng, atMin: number, facilities: ScenarioInputs['facilities'],
  item: ItemId, units: number, severity: 1 | 2 | 3 | 4 | 5, recipientType?: string,
): ScheduledScenarioEvent {
  const f = rngPick(rng, facilities);
  return {
    atMin: Math.round(atMin * 10) / 10,
    type: 'emergency',
    hospitalId: f.id,
    item,
    units,
    severity,
    recipientType,
    note: `SIMULATED ${CATALOG[item].label} request${recipientType ? ` for ${recipientType} recipient (PRBC)` : ''} at ${f.name} (${units} units, severity ${severity})`,
  };
}

/** Seeded stock multiplier per node — bounded, transparent, SIMULATED. */
function stockScale(rng: Rng, lo: number, hi: number): number {
  return Math.round(rngRange(rng, lo, hi) * 100) / 100;
}

/** Build absolute (clamped at apply time) stock adjustments for a node set. */
function stockAdjustments(
  rng: Rng,
  nodes: { id: string; inventory?: Record<ItemId, StockLevel> }[],
  scaleLo: number, scaleHi: number,
  items: ItemId[] = ALL_ITEMS,
): InitialConditions['stockAdjustments'] {
  const out: InitialConditions['stockAdjustments'] = [];
  for (const n of nodes) {
    if (!n.inventory) continue;
    for (const item of items) {
      const cur = n.inventory[item]?.units;
      if (cur === undefined) continue;
      const units = Math.max(0, Math.round(cur * stockScale(rng, scaleLo, scaleHi)));
      out.push({ nodeId: n.id, item, units });
    }
  }
  return out;
}

/** Seeded drone availability — fleet composition unchanged; only status/battery vary. */
function droneConditions(rng: Rng, drones: { id: string }[], chargingCount: number, batteryLo = 55, batteryHi = 95): InitialConditions['drones'] {
  const ids = [...drones.map((d) => d.id)];
  // seeded shuffle
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return drones.map((d, i) =>
    i < chargingCount
      ? { droneId: d.id, status: 'charging' as const, battery: rngInt(rng, 30, 60) }
      : { droneId: d.id, status: 'idle' as const, battery: rngInt(rng, batteryLo, batteryHi) },
  );
}

function weatherCondition(rng: Rng, windLo: number, windHi: number, stormActive: boolean): NonNullable<InitialConditions['weather']> {
  const windKmh = Math.round(rngRange(rng, windLo, windHi));
  const windFromDeg = rngInt(rng, 0, 359);
  const label = stormActive ? `simulated storm, wind ${windKmh} km/h` : windKmh >= 40 ? `simulated windy, ${windKmh} km/h` : windKmh >= 25 ? `simulated breezy, ${windKmh} km/h` : `simulated calm, ${windKmh} km/h`;
  return { windKmh, windFromDeg, stormActive, label };
}

/** Generate a scenario spec. Deterministic in (preset, seed, inputs). */
export function generateScenario(
  preset: ScenarioPreset,
  seed: number,
  inputs: ScenarioInputs,
  generatedAt = new Date().toISOString(),
): ScenarioSpec {
  const rng = mulberry32(seed);
  const { facilities, hubs, drones = [], stormId } = inputs;
  const events: ScheduledScenarioEvent[] = [];
  const effectivePreset: Exclude<ScenarioPreset, 'random'> =
    preset === 'random' ? rngPick(rng, ['normal', 'rural-emergency', 'blood-shortage', 'severe-weather', 'multi-emergency', 'supply-disruption'] as const) : preset;

  const mostIsolated = [...facilities].sort((a, b) => (b.isolationKm ?? 0) - (a.isolationKm ?? 0))[0] ?? facilities[0];

  // ---- seed-dependent INITIAL CONDITIONS (all SIMULATED) ----
  let stock: InitialConditions['stockAdjustments'] = [];
  let dronesIc = droneConditions(rng, drones, 0);
  let weather: InitialConditions['weather'];

  if (effectivePreset === 'normal') {
    stock = [...stockAdjustments(rng, hubs, 0.8, 1.0), ...stockAdjustments(rng, facilities, 0.8, 1.0)];
    dronesIc = droneConditions(rng, drones, 0);
    weather = weatherCondition(rng, 4, 14, false);
    const n = rngInt(rng, 2, 3);
    for (let i = 0; i < n; i++) {
      events.push(emergencyEvent(rng, rngRange(rng, 0, 90), facilities, rngPick(rng, ROUTINE_ITEMS), rngInt(rng, 2, 6), rngPick(rng, [1, 2, 2, 3] as const)));
    }
  } else if (effectivePreset === 'rural-emergency') {
    stock = [...stockAdjustments(rng, hubs, 0.7, 1.0), ...stockAdjustments(rng, facilities, 0.7, 1.0)];
    dronesIc = droneConditions(rng, drones, 0);
    weather = weatherCondition(rng, 5, 18, false);
    const f = mostIsolated;
    events.push({
      atMin: rngRange(rng, 0, 5), type: 'emergency', hospitalId: f.id,
      item: rngPick(rng, CRITICAL_ITEMS), units: rngInt(rng, 4, 8), severity: 5,
      note: `SIMULATED urgent emergency at remote facility ${f.name} (severity 5)`,
    });
    if (rng() < 0.5) events.push(emergencyEvent(rng, rngRange(rng, 20, 60), facilities, rngPick(rng, ROUTINE_ITEMS), rngInt(rng, 2, 5), 2));
  } else if (effectivePreset === 'blood-shortage') {
    // constrained compatible blood inventory at hubs + urgent recipient-typed request
    const bloodItems: ItemId[] = ['blood_o_neg', 'blood_o_pos'];
    stock = [
      ...stockAdjustments(rng, hubs, 0.7, 1.0, ALL_ITEMS.filter((i) => !bloodItems.includes(i))),
      ...stockAdjustments(rng, hubs, 0, 0.25, bloodItems), // blood stock reduced to 0–25% of baseline
      ...stockAdjustments(rng, facilities, 0.7, 1.0),
    ];
    dronesIc = droneConditions(rng, drones, 0);
    weather = weatherCondition(rng, 5, 16, false);
    const recipient = rngPick(rng, BLOOD_TYPES) as BloodType;
    const compatibleUnits = compatibleBloodUnitsAtHubs(hubs as Hub[], recipient);
    // note: hub inventory here is pre-adjustment; allocation below uses adjusted intent —
    // bound the request to roughly what the reduced stock can serve (min 1 = real shortage case)
    const units = Math.max(1, Math.min(rngInt(rng, 3, 8), Math.max(1, Math.ceil(compatibleUnits * 0.2))));
    const alloc = allocateCompatibleBlood(hubs as Hub[], recipient, units);
    const donorItem = (Object.keys(alloc)[0] ?? 'blood_o_neg') as ItemId;
    const donorUnits = alloc[donorItem] ?? units;
    events.push(emergencyEvent(rng, rngRange(rng, 0, 5), facilities, donorItem, Math.max(1, donorUnits), rngPick(rng, [4, 5] as const), recipient));
    if (rng() < 0.6) events.push(emergencyEvent(rng, rngRange(rng, 30, 80), facilities, rngPick(rng, ROUTINE_ITEMS), rngInt(rng, 2, 4), 2));
  } else if (effectivePreset === 'severe-weather') {
    stock = [...stockAdjustments(rng, hubs, 0.8, 1.0), ...stockAdjustments(rng, facilities, 0.8, 1.0)];
    dronesIc = droneConditions(rng, drones, rngInt(rng, 0, 1)); // possibly one drone charging
    weather = weatherCondition(rng, 35, 55, true); // simulated storm active
    if (stormId) {
      events.push({ atMin: rngRange(rng, 5, 20), type: 'storm', note: `SIMULATED storm cell activated (seed ${seed})` });
    }
    const n = rngInt(rng, 1, 2);
    for (let i = 0; i < n; i++) {
      events.push(emergencyEvent(rng, rngRange(rng, 0, 40), facilities, rngPick(rng, [...ROUTINE_ITEMS, ...CRITICAL_ITEMS]), rngInt(rng, 2, 7), rngPick(rng, [3, 4, 5] as const)));
    }
  } else if (effectivePreset === 'multi-emergency') {
    stock = [...stockAdjustments(rng, hubs, 0.5, 0.8), ...stockAdjustments(rng, facilities, 0.5, 0.8)];
    dronesIc = droneConditions(rng, drones, rngInt(rng, 1, 2)); // limited drones
    weather = weatherCondition(rng, 8, 22, false);
    const n = rngInt(rng, 3, 5);
    for (let i = 0; i < n; i++) {
      events.push(emergencyEvent(rng, rngRange(rng, 0, 10), facilities, rngPick(rng, [...ROUTINE_ITEMS, ...CRITICAL_ITEMS]), rngInt(rng, 2, 8), rngPick(rng, [3, 4, 5] as const)));
    }
  } else if (effectivePreset === 'supply-disruption') {
    // constrained UPSTREAM stock (tier 1/2), moderate local hubs — downstream consequences
    const upstream = hubs.filter((h) => (h as Hub).tier === 1 || (h as Hub).tier === 2);
    const local = hubs.filter((h) => !upstream.includes(h as Hub));
    stock = [
      ...stockAdjustments(rng, upstream as { id: string; inventory?: Record<ItemId, StockLevel> }[], 0.05, 0.2),
      ...stockAdjustments(rng, local, 0.4, 0.7),
      ...stockAdjustments(rng, facilities, 0.6, 1.0),
    ];
    dronesIc = droneConditions(rng, drones, rngInt(rng, 0, 1));
    weather = weatherCondition(rng, 6, 20, false);
    // competing requests for the scarcest item across local hubs — bounded by stock
    let scarcest: ItemId = 'iv_fluids';
    let minUnits = Infinity;
    for (const item of ALL_ITEMS) {
      const total = local.reduce((a, h) => a + Math.max(0, h.inventory[item]?.units ?? 0), 0);
      if (total < minUnits) { minUnits = total; scarcest = item; }
    }
    const n = rngInt(rng, 2, 4);
    for (let i = 0; i < n; i++) {
      const units = Math.max(1, Math.min(rngInt(rng, 2, 6), Math.ceil(minUnits / n) || 1));
      events.push(emergencyEvent(rng, rngRange(rng, 0, 15), facilities, scarcest, units, rngPick(rng, [3, 4] as const)));
    }
  }

  events.sort((a, b) => a.atMin - b.atMin);
  return {
    id: `scn-${seed.toString(36)}-${seedFromString(effectivePreset).toString(36)}`,
    seed,
    preset: effectivePreset,
    requestedPreset: preset,
    generatedAt,
    label: `${effectivePreset} (seed ${seed})`,
    events,
    initialConditions: { stockAdjustments: stock, drones: dronesIc, weather },
  };
}
