// Seed world for the demo: a mountainous remote region (Karakoram-style,
// Gilgit-Baltistan coordinates) with two drone distribution centres and five
// facilities. ALL DATA IS SIMULATED.
import type {
  Drone,
  Hospital,
  Hub,
  ItemId,
  StockLevel,
  WorldState,
} from './types.ts';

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

const hospitals: Hospital[] = [
  {
    id: 'skardu_hospital',
    name: 'Skardu District Hospital',
    coordinates: [75.6333, 35.2972],
    kind: 'hospital',
    roadAccess: true,
    urgency: 0,
    inventory: inv({
      blood_o_neg: [8, 0.6, 6],
      blood_o_pos: [14, 0.8, 8],
      antivenom: [10, 0.3, 6],
      insulin: [20, 0.5, 10],
      oxytocin: [12, 0.2, 6],
      iv_fluids: [30, 1.2, 15],
      tourniquet: [18, 0.2, 8],
      morphine: [25, 0.3, 10],
    }),
  },
  {
    id: 'khaplu_clinic',
    name: 'Khaplu Rural Clinic',
    coordinates: [76.2, 35.9167],
    kind: 'clinic',
    roadAccess: true,
    urgency: 0,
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
    id: 'shigar_clinic',
    name: 'Shigar Valley Clinic',
    coordinates: [76.0833, 35.425],
    kind: 'clinic',
    roadAccess: true,
    urgency: 0,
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
    id: 'hushe_clinic',
    name: 'Hushe Clinic',
    coordinates: [76.3667, 35.9333],
    kind: 'clinic',
    roadAccess: true,
    urgency: 0,
    // insulin running low: 2 units / 0.4 per hour = 5h left -> predictive trigger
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
    id: 'dassu_clinic',
    name: 'Dassu Emergency Post',
    coordinates: [76.5833, 35.7],
    kind: 'clinic',
    roadAccess: true,
    urgency: 0,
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
];

const hubs: Hub[] = [
  {
    id: 'hub_skardu',
    name: 'Skardu Distribution Centre',
    coordinates: [75.6333, 35.2972],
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
    id: 'hub_gilgit',
    name: 'Gilgit Distribution Centre',
    coordinates: [74.3167, 35.9167],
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

// Lifeline X1: range 220 km, payload 5 kg, cruise 100 km/h (simulated specs).
const drones: Drone[] = [
  { id: 'drone_1', name: 'Lifeline-1', homeHubId: 'hub_skardu', coordinates: [75.6333, 35.2972], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_2', name: 'Lifeline-2', homeHubId: 'hub_skardu', coordinates: [75.6333, 35.2972], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_3', name: 'Lifeline-3', homeHubId: 'hub_gilgit', coordinates: [74.3167, 35.9167], battery: 92, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
  { id: 'drone_4', name: 'Lifeline-4', homeHubId: 'hub_gilgit', coordinates: [74.3167, 35.9167], battery: 100, payload: 5, range: 220, cruiseSpeedKmh: 100, status: 'idle', currentMissionId: null },
];

export function createInitialWorld(): WorldState {
  return {
    timeMin: 0,
    hospitals: structuredClone(hospitals),
    hubs: structuredClone(hubs),
    drones: structuredClone(drones),
    missions: [],
    weather: {
      windKmh: 14,
      windFromDeg: 315,
      storms: [
        {
          // sits almost exactly on the direct Skardu -> Khaplu line; the demo activates it mid-flight
          id: 'storm_karakoram',
          label: 'Karakoram storm cell',
          center: [75.93, 35.63],
          radiusKm: 16,
          windKmh: 60,
          active: false,
        },
      ],
    },
    explanations: [],
    stats: { missionsDispatched: 0, deliveriesCompleted: 0, predictiveDispatches: 0, totalTimeSavedMin: 0 },
  };
}
