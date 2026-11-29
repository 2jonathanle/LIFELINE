// Finite-inventory supply-chain engine helpers (pure, testable).
// Server-side network construction lives in server/services/distributionNetwork.ts;
// the tick-time replenishment math lives here so the engine never imports server code.
import type { Hub, ItemId, StockLevel } from '../shared/types.ts';
import { CATALOG } from './inventory.ts';

export interface ReplenishmentConfig {
  replenishmentLeadHours: number;
  replenishmentQty: number;
}

export const DEFAULT_REPLENISHMENT: ReplenishmentConfig = {
  replenishmentLeadHours: 12,
  replenishmentQty: 30,
};

/** Available (unallocated) units — dispatch decrements `units` directly, so
 *  on-hand units ARE the available stock; `reservedUnits` is a display counter. */
export function availableUnits(s: StockLevel): number {
  return Math.max(0, s.units);
}

/** Advance upstream replenishment by dtMin. When a hub's lead time elapses,
 *  move replenishmentQty (capped by downstream capacity and upstream stock)
 *  from the upstream node to the hub. Deterministic; never throws. */
export function advanceReplenishment(
  hubs: Hub[],
  dtMin: number,
  cfg: ReplenishmentConfig = DEFAULT_REPLENISHMENT,
): { hubId: string; item: ItemId; units: number; fromTier: number }[] {
  const events: { hubId: string; item: ItemId; units: number; fromTier: number }[] = [];
  const byId = new Map(hubs.map((h) => [h.id, h]));
  for (const hub of hubs) {
    if (hub.tier === 1 || hub.tier === undefined) continue;
    hub.hoursSinceReplenishment = (hub.hoursSinceReplenishment ?? 0) + dtMin / 60;
    const lead = hub.replenishmentLeadHours ?? cfg.replenishmentLeadHours;
    if (hub.hoursSinceReplenishment < lead) continue;
    hub.hoursSinceReplenishment = 0;
    const up = hub.upstreamId ? byId.get(hub.upstreamId) : undefined;
    if (!up) continue;
    for (const item of Object.keys(CATALOG) as ItemId[]) {
      const s = hub.inventory[item];
      const u = up.inventory[item];
      if (!s || !u) continue;
      const cap = s.capacityUnits ?? Infinity;
      const room = Math.max(0, cap - s.units);
      const qty = Math.min(cfg.replenishmentQty, room, Math.max(0, u.units));
      if (qty <= 0) continue;
      s.units += qty;
      u.units -= qty;
      events.push({ hubId: hub.id, item, units: qty, fromTier: up.tier ?? 1 });
    }
  }
  return events;
}

/** Stockout risk classification for one stock record. */
export function stockoutRiskOf(s: StockLevel, hoursUntilStockout: number | null): 'none' | 'low' | 'high' | 'stockout' {
  if (s.units <= 0) return 'stockout';
  if (hoursUntilStockout !== null && hoursUntilStockout < 2) return 'high';
  if (s.units <= (s.minUnits ?? 0)) return 'high';
  if (hoursUntilStockout !== null && hoursUntilStockout < 8) return 'low';
  if (s.units <= s.reorderPoint) return 'low';
  return 'none';
}
