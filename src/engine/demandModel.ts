// Transparent demand model for simulated facility inventory.
//
// CREDIBILITY: until authorised DMSIC/HOSxP inventory or NHSO facility-level
// utilisation data is available, EVERY per-facility demand figure here is a
// SIMULATION ASSUMPTION. The model exposes its inputs explicitly so real data
// can replace assumptions one input at a time without changing the engine.
//
// Inputs (in priority order, first available wins per facility):
//   1. real facility-level consumption data (authorised source) — none available yet
//   2. hospital category (hospital vs clinic) — real, from the OSM directory tags
//   3. beds, when the source provides them — real OSM tag, often absent
//   4. province population served — NOT used (no reliable per-facility catchment)
// No false precision: variability is a labelled assumption, not a measurement.
import type { CatalogItem, FacilityKind, ItemId, StockLevel } from '../shared/types.ts';
import { CATALOG } from './inventory.ts';

export interface DemandAssumptions {
  /** base average daily demand (units/day) ranges by facility kind — SIMULATED */
  dailyDemandByKind: Record<FacilityKind, Record<ItemId, [number, number]>>;
  /** coefficient of variation of daily demand — SIMULATED assumption */
  demandCv: number;
  /** replenishment lead time from the serving hub, hours — SIMULATED assumption */
  leadTimeHours: number;
  /** safety-stock service factor (z, ~1.65 = 95% cycle service) — SIMULATED assumption */
  safetyZ: number;
  note: string;
}

export const DEMAND_ASSUMPTIONS: DemandAssumptions = {
  dailyDemandByKind: {
    hospital: {
      blood_o_neg: [0.4, 1.2], blood_o_pos: [1.0, 2.5], antivenom: [0.2, 0.6], insulin: [2, 6],
      oxytocin: [0.3, 0.9], iv_fluids: [3, 8], tourniquet: [0.2, 0.6], morphine: [0.5, 1.5],
    },
    clinic: {
      blood_o_neg: [0.05, 0.2], blood_o_pos: [0.1, 0.4], antivenom: [0.05, 0.15], insulin: [0.5, 1.5],
      oxytocin: [0.05, 0.2], iv_fluids: [0.5, 1.5], tourniquet: [0.05, 0.15], morphine: [0.1, 0.3],
    },
  },
  demandCv: 0.4,
  leadTimeHours: 6,
  safetyZ: 1.65,
  note:
    'All demand ranges are SIMULATION ASSUMPTIONS for the hackathon demo. No NHSO facility-level ' +
    'utilisation or DMSIC inventory data is publicly accessible without institutional permission, so ' +
    'national utilisation aggregates are NOT applied to individual facilities.',
};

/** Deterministic pseudo-random in [0,1) from a string (stable per facility+item). */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

export interface DemandEstimate {
  item: ItemId;
  avgDailyDemand: number;
  consumptionPerHour: number;
  dailyStdDev: number; // assumed = cv * mean
  leadTimeHours: number;
  safetyStock: number;
  reorderPoint: number;
  inputs: string[]; // explicit list of what fed this estimate
  classification: 'simulated';
}

/** Demand estimate for one item at one facility, with its inputs exposed. */
export function estimateDemand(
  facilityId: string,
  kind: FacilityKind,
  item: ItemId,
  beds?: number,
  assumptions: DemandAssumptions = DEMAND_ASSUMPTIONS,
): DemandEstimate {
  const [lo, hi] = assumptions.dailyDemandByKind[kind][item];
  let avgDaily = lo + hash01(facilityId + item + 'd') * (hi - lo);
  const inputs: string[] = [`kind=${kind} (from OSM source tags)`];
  if (beds && Number.isFinite(beds) && beds > 0) {
    // scale mildly with real bed count when the OSM tag provides one
    avgDaily *= Math.min(2.5, 0.5 + beds / 200);
    inputs.push(`beds=${beds} (OSM beds tag, real but often absent)`);
  }
  const consumptionPerHour = avgDaily / 24;
  const dailyStdDev = assumptions.demandCv * avgDaily;
  const safetyStock = assumptions.safetyZ * dailyStdDev * Math.sqrt(assumptions.leadTimeHours / 24);
  const reorderPoint = Math.max(2, Math.round(consumptionPerHour * assumptions.leadTimeHours + safetyStock));
  return {
    item,
    avgDailyDemand: avgDaily,
    consumptionPerHour,
    dailyStdDev,
    leadTimeHours: assumptions.leadTimeHours,
    safetyStock,
    reorderPoint,
    inputs,
    classification: 'simulated',
  };
}

/** Build a full simulated StockLevel record for a facility, demand-model driven. */
export function simulatedStock(
  facilityId: string,
  kind: FacilityKind,
  opts: { beds?: number; initialUnits?: [number, number]; forceLowItem?: ItemId; assumptions?: DemandAssumptions } = {},
): Record<ItemId, StockLevel> {
  const a = opts.assumptions ?? DEMAND_ASSUMPTIONS;
  const items = Object.keys(CATALOG) as ItemId[];
  const out = {} as Record<ItemId, StockLevel>;
  for (const item of items) {
    const d = estimateDemand(facilityId, kind, item, opts.beds, a);
    const [ulo, uhi] = opts.initialUnits ?? (kind === 'hospital' ? [4, 20] : [1, 6]);
    let units = ulo + hash01(facilityId + item + 'u') * (uhi - ulo);
    let cph = d.consumptionPerHour;
    // deterministic "low stock" scenario seed so the demo always has a shortage to find
    if (opts.forceLowItem === item || hash01(facilityId + 'insulin') < 0.25 && item === 'insulin') {
      units = 2;
      cph = Math.max(cph, 0.4);
    }
    out[item] = { units, consumptionPerHour: cph, reorderPoint: d.reorderPoint };
  }
  return out;
}

/** Safety-stock / reorder-point math (pure, testable). */
export function safetyStockUnits(avgDailyDemand: number, cv: number, leadTimeHours: number, z: number): number {
  const dailyStdDev = cv * avgDailyDemand;
  return z * dailyStdDev * Math.sqrt(leadTimeHours / 24);
}

export function catalogItem(item: ItemId): CatalogItem {
  return CATALOG[item];
}
