// Region service: builds the OPERATIONAL simulation world for a selected Thai
// province from the nationwide directory. The directory itself never depends
// on the selected region. Road routes are computed ONLY for region facilities
// and region hubs (never nationwide) and are cached + rate-limited (OSRM demo
// server allows ~1 req/s).
import type { DataSourceMetadata, Hospital, Hub, ItemId, LngLat, StockLevel, WorldState } from '../../src/shared/types.ts';
import { fetchTimeoutMs } from '../../src/shared/timeout.ts';
import { haversineKm } from '../../src/engine/geo.ts';
import { PROVINCES } from '../data/provinces.ts';
import { facilitiesInProvince, getDirectory, isolationKmOf } from './nationalFacilityService.ts';
import { buildRoadTable } from './roadRouting.ts';
import { analyzeFacility } from './roadImpact.ts';
import { buildFleet, DEFAULT_FLEET } from './fleetService.ts';
import { buildUpstreamChain, linkProvincialHub, finiteHubStock, DEFAULT_NETWORK_CONFIG } from './distributionNetwork.ts';
import { simulatedStock } from '../../src/engine/demandModel.ts';
import type { FloodArea } from './floodAreas.ts';
import { thailandDemoWorld } from '../../src/shared/region.ts';

// Facility inventory is SIMULATED and driven by the transparent demand model
// (src/engine/demandModel.ts): every figure's inputs are exposed there and all
// of them are labelled simulation assumptions until authorised inventory data
// (DMSIC/HOSxP) is available.
function simulatedInventory(id: string, isHospital: boolean, beds?: number): Record<ItemId, StockLevel> {
  return simulatedStock(id, isHospital ? 'hospital' : 'clinic', { beds });
}

const MAJOR_HUBS: [string, LngLat][] = [
  ['Chiang Mai', [98.9859, 18.7883]],
  ['Bangkok', [100.5018, 13.7563]],
];

/**
 * Build the simulation world for a province. Facilities come from the real
 * nationwide directory; hubs are hypothetical (province capital + nearest
 * major city); inventories/drones/weather-scenario are simulated and labelled.
 */
export async function buildRegionWorld(
  province: string,
  mode: 'demo' | 'real-world',
  opts: {
    floodAreas?: FloodArea[];
    closures?: FloodArea[];
    warnings?: WorldState['weather']['warnings'];
    wind?: { windKmh: number; windFromDeg: number | null };
    dataSources?: DataSourceMetadata[];
    /** True = skip OSRM entirely; facilities keep labelled haversine estimates until
     *  refreshRoadTable patches real road times in the background. Keeps DEMO MODE
     *  fully offline and region/mode switches instant. */
    deferRoads?: boolean;
    /** seed for varying WHICH directory facilities join the simulation (real records, seeded choice) */
    selectionSeed?: number;
  } = {},
): Promise<WorldState> {
  const prov = PROVINCES.find((p) => p.name === province);
  if (!prov) throw new Error(`unknown province: ${province}`);
  const base = thailandDemoWorld();

  const dirFacilities = facilitiesInProvince(province, 12, opts.selectionSeed);
  const hospitals: Hospital[] = dirFacilities.map((f) => ({
    id: `sim_${f.id.replace(/[^a-z0-9]/gi, '_')}`,
    name: f.name,
    coordinates: f.coordinates!,
    kind: f.category === 'hospital' ? 'hospital' : 'clinic',
    roadAccess: true,
    province: f.province,
    isolationKm: isolationKmOf(f),
    urgency: 0,
    provenance: {
      source: f.source,
      retrievedAt: f.retrievedAt,
      status: 'cached',
      isSimulated: false,
      note: `Real facility record (${f.ownership}${f.hcode ? `, HCODE ${f.hcode}` : ''}). Inventory/consumption SIMULATED.`,
    },
    inventory: simulatedInventory(f.id, f.category === 'hospital', f.beds),
  }));

  // hypothetical hubs: province capital + nearest major city
  const nearestMajor = MAJOR_HUBS.map(([n, c]) => ({ n, c, d: haversineKm(prov.capital, c) })).sort((a, b) => a.d - b.d)[0];
  const hubs: Hub[] = [
    {
      id: `hub_${province.toLowerCase().replace(/\s/g, '_')}`,
      name: `${province} Hub (hypothetical)`,
      coordinates: prov.capital,
      hypothetical: true,
      provenance: { source: 'Hypothetical tier-3 distribution hub at the provincial capital (simulated, finite stock)', status: 'simulated', classification: 'simulated', isSimulated: true },
      inventory: finiteHubStock(`hub_${province.toLowerCase().replace(/\s/g, '_')}`, DEFAULT_NETWORK_CONFIG),
    },
    {
      id: `hub_${nearestMajor.n.toLowerCase().replace(/\s/g, '_')}`,
      name: `${nearestMajor.n} Hub (hypothetical)`,
      coordinates: nearestMajor.c,
      hypothetical: true,
      provenance: { source: 'Hypothetical distribution hub at a major city (simulated, finite stock)', status: 'simulated', classification: 'simulated', isSimulated: true },
      inventory: finiteHubStock(`hub_${nearestMajor.n.toLowerCase().replace(/\s/g, '_')}`, DEFAULT_NETWORK_CONFIG),
    },
  ];
  // multi-tier chain: tier-3 provincial hub replenished from a hypothetical
  // tier-2 regional centre, itself replenished from a tier-1 national node
  // (GPO — real organisation, coordinates unverified). All finite + labelled.
  const upstream = buildUpstreamChain(hubs[0].coordinates, nearestMajor, province, DEFAULT_NETWORK_CONFIG);
  linkProvincialHub(hubs[0], upstream[1].id, DEFAULT_NETWORK_CONFIG);
  hubs.push(...upstream);

  // mixed virtual fleet from real-world reference aircraft profiles (hypothetical)
  const drones = buildFleet(
    hubs.map((h) => h.id),
    DEFAULT_FLEET,
  );
  for (const d of drones) {
    const hub = hubs.find((h) => h.id === d.homeHubId)!;
    d.coordinates = hub.coordinates;
  }

  // storm cell placed on the direct line to the most isolated facility
  const farthest = hospitals.length
    ? [...hospitals].sort((a, b) => (b.isolationKm ?? 0) - (a.isolationKm ?? 0))[0]
    : null;
  const storm = farthest
    ? {
        id: 'storm_region',
        label: `${province} storm cell`,
        center: [
          (hubs[0].coordinates[0] + farthest.coordinates[0]) / 2,
          (hubs[0].coordinates[1] + farthest.coordinates[1]) / 2,
        ] as LngLat,
        radiusKm: 14,
        windKmh: 55,
        active: false,
      }
    : base.weather.storms[0];

  const world: WorldState = {
    ...base,
    mode,
    region: province,
    hospitals,
    hubs,
    drones,
    weather: {
      windKmh: opts.wind?.windKmh ?? base.weather.windKmh,
      windFromDeg: opts.wind?.windFromDeg ?? null,
      storms: [storm],
      warnings: opts.warnings ?? [],
    },
    dataSources: opts.dataSources ?? base.dataSources,
    missions: [],
    explanations: [],
    stats: { missionsDispatched: 0, deliveriesCompleted: 0, predictiveDispatches: 0, totalTimeSavedMin: 0 },
    timeMin: 0,
  };

  // real flood/road analysis for the REGION only
  if (opts.floodAreas && opts.floodAreas.length >= 0) {
    for (const h of world.hospitals) {
      await analyzeFacility(h, hubs, opts.floodAreas ?? [], opts.closures ?? [], {
        source: 'GISTDA flood data',
        fetchTimeoutMs: fetchTimeoutMs(),
      });
    }
  }
  // real road minutes for region hubs -> region facilities only (rate-limited, cached).
  // With deferRoads the world ships instantly with labelled haversine estimates; the
  // engine falls back to roadMinutes(..., true) until real OSRM values are patched in.
  if (opts.deferRoads) {
    for (const h of world.hospitals) {
      h.roadMinutesByHub = {};
      h.roadEstimateSource = 'haversine-estimate';
    }
  } else {
    await buildRoadTable(hubs, world.hospitals);
  }
  return world;
}

/** Scenario target: the most isolated facility in the current region. */
