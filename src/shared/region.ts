// ============================================================================
// LIFELINE demo world — THAILAND, Mae Hong Son Province pilot region.
//
// Facility names/coordinates: REAL, verified via OpenStreetMap Nominatim
// (retrieved 2025-11-28, © OpenStreetMap contributors, ODbL) — see provenance.
// Hubs are HYPOTHETICAL (labelled). Inventories, drones, weather, emergencies
// and road status are SIMULATED.
// ============================================================================
import type {
  DataSourceMetadata,
  Drone,
  Hospital,
  Hub,
  ItemId,
  StockLevel,
  WorldState,
} from './types.ts';

const OSM_PROVENANCE: DataSourceMetadata = {
  source: 'OpenStreetMap Nominatim — healthcare facilities, Mae Hong Son Province, Thailand',
  sourceUrl: 'https://nominatim.openstreetmap.org',
  retrievedAt: '2025-11-28',
  status: 'cached',
  isSimulated: false,
  note: 'Real facility names and coordinates (© OpenStreetMap contributors, ODbL), bundled locally so Demo Mode works offline.',
};

const SIM_PROVENANCE: DataSourceMetadata = {
  source: 'Simulated hackathon data — inventories, drones, weather, emergencies, road status',
  status: 'simulated',
  isSimulated: true,
};

function stock(units: number, consumptionPerHour: number, reorderPoint: number): StockLevel {
  return { units, consumptionPerHour, reorderPoint };
}

/** Build a full inventory record from per-item overrides; missing items start empty. */
function inv(
  overrides: Partial<Record<ItemId, [units: number, cph: number, reorder: number]>>,
): Record<ItemId, StockLevel> {
  const items: ItemId[] = [
    'blood_o_neg', 'blood_o_pos', 'antivenom', 'insulin',
    'oxytocin', 'iv_fluids', 'tourniquet', 'morphine',
  ];
  const out = {} as Record<ItemId, StockLevel>;
  for (const id of items) {
    const o = overrides[id];
    out[id] = o ? stock(o[0], o[1], o[2]) : stock(0, 0, 0);
  }
  return out;
}

// Real healthcare facilities in Mae Hong Son (OSM-verified coordinates).
const hospitals: Hospital[] = [
  {
    id: 'pai_hospital',
    name: 'Pai Hospital',
    coordinates: [98.4377, 19.3615],
    kind: 'hospital',
    roadAccess: true,
    province: 'Mae Hong Son',
    urgency: 0,
    provenance: OSM_PROVENANCE,
    inventory: inv({
      blood_o_neg: [1.0, 0.05, 3],
      blood_o_pos: [4, 0.1, 4],
      antivenom: [2, 0.08, 2],
      insulin: [6, 0.15, 4],
      oxytocin: [3, 0.05, 2],
      iv_fluids: [10, 0.4, 6],
      tourniquet: [5, 0.05, 3],
      morphine: [8, 0.08, 4],
    }),
  },
  {
    id: 'khun_yuam_hospital',
    name: 'Khun Yuam Hospital',
    coordinates: [97.9363, 18.8306],
    kind: 'hospital',
    roadAccess: true,
    province: 'Mae Hong Son',
    urgency: 0,
    provenance: OSM_PROVENANCE,
    inventory: inv({
      blood_o_neg: [2, 0.04, 2],
      blood_o_pos: [5, 0.08, 3],
      antivenom: [3, 0.05, 2],
      insulin: [8, 0.12, 4],
      oxytocin: [4, 0.04, 2],
      iv_fluids: [12, 0.35, 6],
      tourniquet: [6, 0.04, 3],
      morphine: [10, 0.06, 4],
    }),
  },
  {
    id: 'mae_la_noi_hospital',
    name: 'Mae La Noi Hospital',
    coordinates: [97.9430, 18.3799],
    kind: 'hospital',
    roadAccess: true,
    province: 'Mae Hong Son',
    urgency: 0,
    provenance: OSM_PROVENANCE,
    // insulin low: 2 units / 0.4 per hour = 5h -> predictive dispatch demo
    inventory: inv({
      blood_o_neg: [0.5, 0.04, 2],
      blood_o_pos: [3, 0.07, 3],
      antivenom: [2, 0.05, 2],
      insulin: [2, 0.4, 4],
      oxytocin: [3, 0.04, 2],
      iv_fluids: [8, 0.3, 5],
      tourniquet: [4, 0.04, 2],
      morphine: [7, 0.05, 3],
    }),
  },
  {
    id: 'mae_sariang_hospital',
    name: 'Mae Sariang Hospital',
    coordinates: [97.9412, 18.1628],
    kind: 'hospital',
    roadAccess: true,
    province: 'Mae Hong Son',
    urgency: 0,
    provenance: OSM_PROVENANCE,
    inventory: inv({
      blood_o_neg: [2, 0.05, 2],
      blood_o_pos: [4, 0.08, 3],
      antivenom: [1, 0.06, 2],
      insulin: [7, 0.1, 4],
      oxytocin: [3, 0.04, 2],
      iv_fluids: [9, 0.3, 5],
      tourniquet: [5, 0.04, 2],
      morphine: [9, 0.05, 3],
    }),
  },
  {
    id: 'sop_moei_hospital',
    name: 'Sop Moei Hospital',
    coordinates: [97.9314, 17.9642],
    kind: 'hospital',
    roadAccess: true,
    province: 'Mae Hong Son',
    urgency: 0,
    provenance: OSM_PROVENANCE,
    inventory: inv({
      blood_o_neg: [2, 0.04, 2],
      blood_o_pos: [4, 0.07, 3],
      antivenom: [2, 0.05, 2],
      insulin: [6, 0.09, 4],
      oxytocin: [3, 0.04, 2],
      iv_fluids: [8, 0.28, 5],
      tourniquet: [4, 0.04, 2],
      morphine: [8, 0.05, 3],
    }),
  },
  {
    id: 'tha_song_yang_hospital',
    name: 'Tha Song Yang Hospital',
    coordinates: [98.2261, 17.2299],
    kind: 'hospital',
    roadAccess: true,
    province: 'Tak', // Tha Song Yang district is in Tak Province, not Mae Hong Son
    urgency: 0,
    provenance: OSM_PROVENANCE,
    inventory: inv({
      blood_o_neg: [1, 0.04, 2],
      blood_o_pos: [3, 0.06, 3],
      antivenom: [2, 0.05, 2],
      insulin: [5, 0.09, 3],
      oxytocin: [3, 0.04, 2],
      iv_fluids: [7, 0.25, 4],
      tourniquet: [4, 0.04, 2],
      morphine: [7, 0.05, 3],
    }),
  },
];

// Hypothetical distribution hubs (simulated — not real facilities).
const HUB_PROVENANCE: DataSourceMetadata = {
  source: 'Hypothetical distribution hubs (simulated locations in real towns)',
  status: 'simulated',
  isSimulated: true,
};

const hubs: Hub[] = [
  {
    id: 'hub_maehongson',
    name: 'Mae Hong Son Town Hub (hypothetical)',
    coordinates: [97.9667, 19.3015], // Mae Hong Son town, OSM-verified
    hypothetical: true,
    provenance: HUB_PROVENANCE,
    inventory: inv({
      blood_o_neg: [40, 0, 0],
      blood_o_pos: [60, 0, 0],
      antivenom: [25, 0, 0],
      insulin: [80, 0, 0],
      oxytocin: [40, 0, 0],
      iv_fluids: [120, 0, 0],
      tourniquet: [60, 0, 0],
      morphine: [100, 0, 0],
    }),
  },
  {
    id: 'hub_chiangmai',
    name: 'Chiang Mai Hub (hypothetical)',
    coordinates: [98.9859, 18.7883], // Chiang Mai city, OSM-verified
    hypothetical: true,
    provenance: HUB_PROVENANCE,
    inventory: inv({
      blood_o_neg: [25, 0, 0],
      blood_o_pos: [40, 0, 0],
      antivenom: [18, 0, 0],
      insulin: [60, 0, 0],
      oxytocin: [30, 0, 0],
      iv_fluids: [90, 0, 0],
      tourniquet: [45, 0, 0],
      morphine: [80, 0, 0],
    }),
  },
];

// Simulated fleet — Lifeline X1: range 220 km, payload 5 kg, cruise 100 km/h.
const drones: Drone[] = [
  { id: 'drone_1', name: 'Lifeline-1', homeHubId: 'hub_maehongson', coordinates: [97.9667, 19.3015], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_2', name: 'Lifeline-2', homeHubId: 'hub_maehongson', coordinates: [97.9667, 19.3015], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_3', name: 'Lifeline-3', homeHubId: 'hub_chiangmai', coordinates: [98.9859, 18.7883], battery: 92, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_4', name: 'Lifeline-4', homeHubId: 'hub_chiangmai', coordinates: [98.9859, 18.7883], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
];

export function thailandDemoWorld(): WorldState {
  return {
    timeMin: 0,
    mode: 'demo',
    region: 'Mae Hong Son',
    dataSources: [OSM_PROVENANCE, SIM_PROVENANCE],
    hospitals: structuredClone(hospitals),
    hubs: structuredClone(hubs),
    drones: structuredClone(drones),
    missions: [],
    weather: {
      windKmh: 12,
      windFromDeg: 250,
      warnings: [],
      storms: [
        {
          // sits on the direct Mae Hong Son -> Pai route; the demo activates it mid-flight
          id: 'storm_pai_corridor',
          label: 'Pai corridor storm cell',
          center: [98.2, 19.331],
          radiusKm: 14,
          windKmh: 55,
          active: false,
        },
      ],
    },
    explanations: [],
    stats: { missionsDispatched: 0, deliveriesCompleted: 0, predictiveDispatches: 0, totalTimeSavedMin: 0 },
  };
}

/** Backwards-compatible alias — the operating country is always Thailand. */
export function createInitialWorld(): WorldState {
  return thailandDemoWorld();
}
