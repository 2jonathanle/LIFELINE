// Medical inventory model + predictive shortage detection.
import type { CatalogItem, Hospital, ItemId, SupplyMap } from '../shared/types.ts';

export const CATALOG: Record<ItemId, CatalogItem> = {
  blood_o_neg: { id: 'blood_o_neg', label: 'O- blood', unitWeightKg: 0.45, criticality: 3 },
  blood_o_pos: { id: 'blood_o_pos', label: 'O+ blood', unitWeightKg: 0.45, criticality: 3 },
  antivenom: { id: 'antivenom', label: 'Antivenom', unitWeightKg: 0.1, criticality: 3 },
  insulin: { id: 'insulin', label: 'Insulin', unitWeightKg: 0.05, criticality: 3 },
  oxytocin: { id: 'oxytocin', label: 'Oxytocin', unitWeightKg: 0.02, criticality: 2 },
  iv_fluids: { id: 'iv_fluids', label: 'IV fluids', unitWeightKg: 1.0, criticality: 2 },
  tourniquet: { id: 'tourniquet', label: 'Tourniquet', unitWeightKg: 0.15, criticality: 2 },
  morphine: { id: 'morphine', label: 'Morphine', unitWeightKg: 0.01, criticality: 2 },
};

/** How far ahead the predictive layer looks, in hours. */
export const PREDICT_HORIZON_H = 8;

export function supplyWeightKg(supplies: SupplyMap): number {
  let w = 0;
  for (const [k, v] of Object.entries(supplies)) {
    w += (CATALOG[k as ItemId]?.unitWeightKg ?? 0) * (v ?? 0);
  }
  return w;
}

export function hoursUntilStockout(units: number, consumptionPerHour: number): number {
  return consumptionPerHour <= 0 ? Infinity : units / consumptionPerHour;
}

export interface ShortageRisk {
  item: ItemId;
  label: string;
  hoursLeft: number;
  units: number;
}

/** Items predicted to run out within the horizon, soonest first. */
export function shortageRisks(h: Hospital): ShortageRisk[] {
  const out: ShortageRisk[] = [];
  for (const [k, s] of Object.entries(h.inventory)) {
    const item = k as ItemId;
    const hoursLeft = hoursUntilStockout(s.units, s.consumptionPerHour);
    if (hoursLeft < PREDICT_HORIZON_H) {
      out.push({ item, label: CATALOG[item].label, hoursLeft, units: s.units });
    }
  }
  return out.sort((a, b) => a.hoursLeft - b.hoursLeft);
}

/** 0..1 facility urgency from predicted stockouts (1 = stockout imminent/active). */
export function urgencyOf(h: Hospital): number {
  let u = 0;
  for (const s of Object.values(h.inventory)) {
    if (s.units <= 0 && s.consumptionPerHour > 0) return 1;
    const hl = hoursUntilStockout(s.units, s.consumptionPerHour);
    if (hl < PREDICT_HORIZON_H) u = Math.max(u, 1 - hl / PREDICT_HORIZON_H);
  }
  return Math.min(1, u);
}

export function maxCriticality(supplies: SupplyMap): number {
  let c = 1;
  for (const k of Object.keys(supplies)) {
    c = Math.max(c, CATALOG[k as ItemId].criticality);
  }
  return c;
}
