// Scenario service: builds a seeded ScenarioSpec from the LIVE world state
// (actual selected facilities, actual hub stock) and attaches it to the engine.
// Generation is deterministic in (preset, seed, world inputs). Only simulated
// operational events are randomised; facility locations and stock stay as-is.
import type { ScenarioMetadata, ScenarioPreset, ScenarioSpec, WorldState } from '../../src/shared/types.ts';
import type { LogisticsEngine } from '../../src/engine/engine.ts';
import { generateScenario } from '../../src/engine/scenario.ts';
import { mulberry32, rngInt } from '../../src/engine/rng.ts';
import { queryDirectory } from './nationalFacilityService.ts';

export interface ScenarioSummary {
  scenario: ScenarioMetadata;
  facilitiesActive: number;
  facilitiesInRegionTotal: number;
  emergencyRequests: number;
  bloodRequests: number;
  disruptions: number;
  dronesAvailable: number;
  dronesTotal: number;
  activeMissions: number;
  hubStockouts: number;
  weatherLabel: string;
  bloodUnitsAtHubs: number;
  weatherSimulated: boolean;
}

export function summarizeScenario(world: WorldState, meta: ScenarioMetadata, events: ScenarioSpec['events'], region: string, weatherSimulated = true): ScenarioSummary {
  const inRegion = queryDirectory({ province: region, page: 0, pageSize: 1 }).total;
  const bloodUnits = world.hubs.reduce((a, h) => a + (h.inventory.blood_o_neg?.units ?? 0) + (h.inventory.blood_o_pos?.units ?? 0), 0);
  return {
    scenario: meta,
    facilitiesActive: world.hospitals.length,
    facilitiesInRegionTotal: inRegion,
    emergencyRequests: events.filter((e) => e.type === 'emergency').length,
    bloodRequests: events.filter((e) => e.type === 'emergency' && (e.item === 'blood_o_neg' || e.item === 'blood_o_pos')).length,
    disruptions: events.filter((e) => e.type === 'storm' || e.type === 'flood').length,
    dronesAvailable: world.drones.filter((d) => d.status === 'idle').length,
    dronesTotal: world.drones.length,
    activeMissions: world.missions.filter((m) => m.status === 'active').length,
    hubStockouts: world.hubs.filter((h) => Object.values(h.inventory).some((s) => s.units <= 0)).length,
    weatherLabel: meta.initial.weatherLabel,
    bloodUnitsAtHubs: Math.round(bloodUnits),
    weatherSimulated,
  };
}

/** Generate + attach a scenario to the engine. Returns metadata and summary. */
export function applyGeneratedScenario(
  engine: LogisticsEngine,
  preset: ScenarioPreset,
  seed: number | undefined,
  region: string,
): ScenarioSummary {
  const world = engine.state;
  const useSeed = seed ?? rngInt(mulberry32((Date.now() % 2147483647) >>> 0), 1, 2 ** 31 - 1);
  // live weather observations must never be randomised: only apply the simulated
  // weather override when the active weather source is not a live real feed
  const weatherLive = world.dataSources.some((d) => /TMD|Meteorological/i.test(d.source) && d.status === 'live');
  const spec = generateScenario(preset, useSeed, {
    facilities: world.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm, inventory: h.inventory })),
    hubs: world.hubs.map((h) => ({ id: h.id, inventory: h.inventory, tier: h.tier }) as never),
    drones: world.drones.map((d) => ({ id: d.id })),
    stormId: world.weather.storms[0]?.id,
  });
  if (weatherLive) delete spec.initialConditions.weather; // keep the real observation
  engine.applyInitialConditions(spec.initialConditions);
  const meta = engine.applyScenario(spec);
  return summarizeScenario(engine.state, meta, spec.events, region, !weatherLive);
}
