// Builds a WorldState for REAL-WORLD mode: real Thai facility coordinates,
// real OSM road distances, real GISTDA flood areas (cut roadAccess) and real
// TMD warnings (hold missions) — combined with explicitly simulated inventory,
// drones and emergencies. Same engine, same algorithms; only inputs differ.
import type { Hospital, ItemId, StockLevel, WorldState } from '../src/shared/types.ts';
import { fetchTimeoutMs } from '../src/shared/timeout.ts';
import { thailandDemoWorld } from '../src/shared/region.ts';
import type { RealWorldData } from './services/realWorld.ts';
import type { OsmFacility } from './integrations/osm.ts';
import { analyzeFacility } from './services/roadImpact.ts';
import { buildRoadTable } from './services/roadRouting.ts';

// Thailand bounding box for coordinate validation (lng, lat)
const THAILAND = { minLng: 97, maxLng: 106, minLat: 5, maxLat: 21 };
function inThailand([lng, lat]: [number, number]): boolean {
  return lng >= THAILAND.minLng && lng <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat;
}

/** Deterministic pseudo-random from a string — stable inventories per facility. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

function simulatedInventory(f: OsmFacility): Record<ItemId, StockLevel> {
  const r = (min: number, max: number) => min + hash(f.id + min.toString()) * (max - min);
  const items: ItemId[] = ['blood_o_neg', 'blood_o_pos', 'antivenom', 'insulin', 'oxytocin', 'iv_fluids', 'tourniquet', 'morphine'];
  const out = {} as Record<ItemId, StockLevel>;
  for (const id of items) {
    const isClinic = f.kind === 'clinic';
    const units = isClinic ? r(1, 6) : r(4, 20);
    const cph = isClinic ? r(0.03, 0.12) : r(0.1, 0.8);
    // make one facility (deterministically) low on insulin so predictions fire
    const insulinLow = hash(f.id + 'insulin') < 0.25;
    out[id] = {
      units: id === 'insulin' && insulinLow ? 2 : units,
      consumptionPerHour: id === 'insulin' && insulinLow ? 0.4 : cph,
      reorderPoint: Math.max(2, Math.round(cph * 8)),
    };
  }
  return out;
}

export async function buildRealWorldWorld(data: RealWorldData): Promise<WorldState> {
  const base = thailandDemoWorld(); // reuses hypothetical hubs, drones, storm geometry

  // real facilities, deduped by name, validated to be inside Thailand, capped
  const seen = new Set<string>();
  const facilities: Hospital[] = [];
  const sorted = [...data.facilities].sort((a, b) => (a.kind === 'hospital' ? -1 : 1) - (b.kind === 'hospital' ? -1 : 1));
  for (const f of sorted) {
    const key = f.name.toLowerCase().trim();
    if (seen.has(key) || !inThailand(f.coordinates) || facilities.length >= 8) continue;
    seen.add(key);
    const osmMeta = data.dataSources.find((d) => d.source.includes('OpenStreetMap'));
    facilities.push({
      id: `rw_${f.id.replace(/[^a-z0-9]/gi, '_')}`,
      name: f.name,
      coordinates: f.coordinates,
      kind: f.kind,
      roadAccess: true,
      province: 'Mae Hong Son',
      urgency: 0,
      provenance: osmMeta ? { ...osmMeta, note: `Facility record: ${osmMeta.note ?? 'OSM'}` } : undefined,
      inventory: simulatedInventory(f),
    });
  }
  // guarantee at least one facility so the sim is usable
  if (facilities.length === 0) {
    facilities.push(...base.hospitals.slice(0, 3));
  }

  // REAL flood analysis: facility exposure + per-hub road impact vs real OSM
  // road geometries. roadAccess=false ONLY on confirmed (authoritative) closure.
  const gistdaMeta = data.dataSources.find((d) => d.source.includes('GISTDA'));
  const floodOpts = {
    source: gistdaMeta?.source ?? 'GISTDA flood data',
    retrievedAt: gistdaMeta?.retrievedAt,
    fetchTimeoutMs: fetchTimeoutMs(),
  };
  for (const h of facilities) {
    h.roadAccess = true; // reset; only confirmed closures flip it
    await analyzeFacility(h, base.hubs, data.floodAreas, data.closures, floodOpts);
  }

  // real OSM road distances hub -> facility (fallback: haversine estimate)
  const osrmMeta = await buildRoadTable(base.hubs, facilities);

  const weather = data.weather
    ? { windKmh: data.weather.windKmh, windFromDeg: data.weather.windFromDeg, storms: base.weather.storms, warnings: data.warnings }
    : { ...base.weather, warnings: data.warnings };

  return {
    ...base,
    mode: 'real-world',
    hospitals: facilities,
    weather,
    dataSources: [...data.dataSources, osrmMeta],
    missions: [],
    explanations: [],
    stats: { missionsDispatched: 0, deliveriesCompleted: 0, predictiveDispatches: 0, totalTimeSavedMin: 0 },
    timeMin: 0,
  };
}

/** Demo mode enhancement: real OSRM road table when reachable (offline-safe). */
export async function enhanceDemoWorld(world: WorldState): Promise<void> {
  const osrmMeta = await buildRoadTable(world.hubs, world.hospitals);
  if (osrmMeta.status === 'live') {
    world.dataSources = [...world.dataSources.filter((d) => !d.source.includes('OSRM')), osrmMeta];
  }
}
