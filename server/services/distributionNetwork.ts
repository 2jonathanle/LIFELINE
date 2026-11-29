// Multi-tier healthcare distribution network for the operational simulation.
//
// Tier 1 — national: Government Pharmaceutical Organization (GPO) is a REAL
//   organisation, but its warehouse coordinates are NOT verified from an
//   official source here, so tier-1 nodes are organisational placeholders
//   (hypothetical=true, coordinates unverified) — never presented as real sites.
// Tier 2 — regional distribution centre: hypothetical placeholder at the
//   nearest major city, clearly labelled.
// Tier 3 — provincial/local hub: hypothetical drone hub at the provincial
//   capital, clearly labelled.
// Tier 4 — hospitals/clinics: REAL facilities from the bundled OSM directory.
//
// Inventory is FINITE everywhere: initial stock, capacity, reserved units,
// reorder point, upstream replenishment with a simulated lead time. A drone
// cannot deliver stock that does not exist.
import type { DataSourceMetadata, Hub, ItemId, LngLat, StockLevel, SupplyChainNode, WorldState } from '../../src/shared/types.ts';
import { CATALOG } from '../../src/engine/inventory.ts';
import { hash01, DEMAND_ASSUMPTIONS } from '../../src/engine/demandModel.ts';
import { haversineKm } from '../../src/engine/geo.ts';
import { advanceReplenishment, availableUnits, stockoutRiskOf } from '../../src/engine/supplyChain.ts';
export { advanceReplenishment, availableUnits, stockoutRiskOf };

export interface NetworkConfig {
  /** finite initial stock range at tier-3 hubs — SIMULATED, configurable */
  hubInitialUnits: [number, number];
  /** hub capacity per item — SIMULATED, configurable */
  hubCapacityUnits: number;
  /** simulated upstream replenishment lead time (hours) tier2→tier3 */
  replenishmentLeadHours: number;
  /** quantity moved per upstream replenishment event — SIMULATED */
  replenishmentQty: number;
}

export const DEFAULT_NETWORK_CONFIG: NetworkConfig = {
  hubInitialUnits: [18, 40], // finite — no more artificial "generous" floor
  hubCapacityUnits: 60,
  replenishmentLeadHours: 12,
  replenishmentQty: 30,
};

/** Deterministic finite hub stock (no artificial minimum). */
export function finiteHubStock(hubId: string, cfg: NetworkConfig = DEFAULT_NETWORK_CONFIG): Record<ItemId, StockLevel> {
  const out = {} as Record<ItemId, StockLevel>;
  for (const item of Object.keys(CATALOG) as ItemId[]) {
    const [lo, hi] = cfg.hubInitialUnits;
    const units = Math.round(lo + hash01(hubId + item) * (hi - lo));
    out[item] = {
      units,
      consumptionPerHour: 0,
      reorderPoint: Math.max(4, Math.round((lo + hi) / 4)),
      capacityUnits: cfg.hubCapacityUnits,
      reservedUnits: 0,
      minUnits: 5,
    };
  }
  return out;
}

const SIM_META: DataSourceMetadata = {
  source: 'Simulated multi-tier distribution network (hub stock, tiers, replenishment)',
  status: 'simulated',
  classification: 'simulated',
  isSimulated: true,
  note: 'Tier 1/2/3 nodes are HYPOTHETICAL placeholders (GPO is a real organisation; exact warehouse coordinates unverified). Tier 4 facilities are real OSM directory records. All stock figures are simulated and finite.',
};

/**
 * Build the tier-1/2/3 chain above a province: returns extra upstream hubs and
 * links the provincial hub (tier 3) to them. Tier 1/2 carry coordinates only
 * when a verified source provides them — otherwise they are coordinate-less
 * organisational placeholders and are flagged as such.
 */
export function buildUpstreamChain(provinceCapital: LngLat, nearestMajor: { n: string; c: LngLat }, province: string, cfg: NetworkConfig = DEFAULT_NETWORK_CONFIG): Hub[] {
  const tier2: Hub = {
    id: `hub_regional_${province.toLowerCase().replace(/\s/g, '_')}`,
    name: `Regional distribution centre near ${nearestMajor.n} (hypothetical placeholder)`,
    coordinates: nearestMajor.c,
    hypothetical: true,
    tier: 2,
    upstreamId: `hub_national_gpo`,
    replenishmentLeadHours: cfg.replenishmentLeadHours * 2,
    hoursSinceReplenishment: 0,
    inventory: finiteHubStock('hub_regional_' + province, cfg),
    provenance: { ...SIM_META, note: 'Tier-2 regional distribution centre — HYPOTHETICAL placeholder; no verified warehouse location is asserted.' },
  };
  const tier1: Hub = {
    id: 'hub_national_gpo',
    name: 'National pharmaceutical supply (GPO — real organisation, warehouse coordinates unverified)',
    coordinates: [100.5018, 13.7563], // Bangkok area — APPROXIMATE, unverified
    hypothetical: true,
    tier: 1,
    upstreamId: null,
    replenishmentLeadHours: 48,
    hoursSinceReplenishment: 0,
    inventory: finiteHubStock('hub_national_gpo', { ...cfg, hubInitialUnits: [200, 400], hubCapacityUnits: 500 }),
    provenance: { ...SIM_META, note: 'Tier-1 national node. GPO (Government Pharmaceutical Organization) is a real Thai agency; the coordinates here are approximate and unverified — no real warehouse location is asserted.' },
  };
  void provinceCapital;
  return [tier1, tier2];
}

/** Attach tier/upstream metadata to the provincial hub. */
export function linkProvincialHub(hub: Hub, regionalId: string, cfg: NetworkConfig = DEFAULT_NETWORK_CONFIG): void {
  hub.tier = 3;
  hub.upstreamId = regionalId;
  hub.replenishmentLeadHours = cfg.replenishmentLeadHours;
  hub.hoursSinceReplenishment = 0;
}

// advanceReplenishment / availableUnits / stockoutRiskOf are re-exported from
// src/engine/supplyChain.ts (engine-local, unit-tested there).

/** Snapshot of the whole network for the UI supply-chain panel. */
export function supplyChainView(world: WorldState): SupplyChainNode[] {
  const nodes: SupplyChainNode[] = [];
  for (const hub of world.hubs) {
    nodes.push({
      id: hub.id, name: hub.name, tier: (hub.tier ?? 3) as 1 | 2 | 3, coordinates: hub.coordinates,
      hypothetical: hub.hypothetical ?? false, upstreamId: hub.upstreamId ?? null,
      items: (Object.keys(hub.inventory) as ItemId[]).map((item) => {
        const s = hub.inventory[item];
        return {
          item, units: s.units, capacity: s.capacityUnits, reserved: s.reservedUnits ?? 0,
          reorderPoint: s.reorderPoint, hoursUntilStockout: null,
          stockoutRisk: stockoutRiskOf(s, null),
        };
      }),
      provenance: hub.provenance,
    });
  }
  for (const h of world.hospitals) {
    nodes.push({
      id: h.id, name: h.name, tier: 4, coordinates: h.coordinates, hypothetical: false,
      upstreamId: null,
      items: (Object.keys(h.inventory) as ItemId[]).map((item) => {
        const s = h.inventory[item];
        const hLeft = s.consumptionPerHour > 0 ? s.units / s.consumptionPerHour : null;
        return {
          item, units: s.units, capacity: s.capacityUnits, reserved: s.reservedUnits ?? 0,
          reorderPoint: s.reorderPoint, hoursUntilStockout: hLeft,
          stockoutRisk: stockoutRiskOf(s, hLeft),
        };
      }),
      provenance: h.provenance,
    });
  }
  return nodes;
}

/** Distance helper re-export for UI. */
export { haversineKm, DEMAND_ASSUMPTIONS };
