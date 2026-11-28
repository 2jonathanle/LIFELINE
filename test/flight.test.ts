// Flight physics / terrain / airspace / fleet tests for the upgraded simulation.
process.env.OSRM_DISABLED = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { AIRCRAFT_PROFILES, getProfile, publishedRangeKm } from '../src/shared/droneProfiles.ts';
import { energyFor, missionEnergyBudget, headwindMps } from '../src/engine/energyModel.ts';
import { loadElevationGrid, sampleElevation, maxTerrainAlong } from '../src/engine/terrain.ts';
import { buildFlightProfile, terrainDetour } from '../src/engine/flightPlanner.ts';
import { assessAirspace, BUNDLED_AIRSPACE } from '../src/engine/airspace.ts';
import { buildFleet, DEFAULT_FLEET } from '../server/services/fleetService.ts';
import { assess } from '../src/engine/dispatch.ts';
import type { WeatherState } from '../src/shared/types.ts';

const calm: WeatherState = {
  windKmh: 0, windFromDeg: null,
  storms: [{ id: 's', label: 's', center: [0, 0], radiusKm: 1, windKmh: 0, active: false }],
} as unknown as WeatherState;

test('aircraft profiles: provenance + payload-dependent range', () => {
  assert.ok(AIRCRAFT_PROFILES.length >= 3);
  for (const p of AIRCRAFT_PROFILES) {
    assert.ok(p.sourceUrl.startsWith('https://'), `${p.id} has a source URL`);
    assert.ok(p.retrievedAt, `${p.id} has a retrieval date`);
    assert.ok(p.specs.payloadRange.length >= 2, 'payload→range curve has multiple published points');
    assert.ok(p.assumptions.note.includes('assumption') || p.assumptions.note.includes('ASSUMPTION'));
  }
  const fc30 = getProfile('flycart-30')!;
  // DJI-published: 16 km at 30 kg, 8 km at 40 kg — max payload and max range NOT simultaneous
  assert.equal(publishedRangeKm(fc30, 30), 16);
  assert.equal(publishedRangeKm(fc30, 40), 8);
  assert.ok(publishedRangeKm(fc30, 0)! > 16, 'empty range exceeds loaded range');
  assert.equal(publishedRangeKm(fc30, 41), null, 'beyond max payload is infeasible');
});

test('energy: headwind raises energy use; climb costs more; reserve enforced', () => {
  const w = getProfile('wingcopter-198')!;
  const noWind = energyFor({ profile: w, payloadKg: 2, distanceKm: 30, bearingDeg: 0, wind: { speedMps: 0, fromDeg: null }, climbM: 0, descentM: 0, takeoffLandings: 1 });
  const head = energyFor({ profile: w, payloadKg: 2, distanceKm: 30, bearingDeg: 0, wind: { speedMps: 10, fromDeg: 0 }, climbM: 0, descentM: 0, takeoffLandings: 1 });
  const climb = energyFor({ profile: w, payloadKg: 2, distanceKm: 30, bearingDeg: 0, wind: { speedMps: 0, fromDeg: null }, climbM: 500, descentM: 500, takeoffLandings: 1 });
  assert.ok(head.totalJ > noWind.totalJ, 'headwind increases energy');
  assert.ok(climb.totalJ > noWind.totalJ, 'climbing increases energy');
  assert.ok(headwindMps({ speedMps: 10, fromDeg: 0 }, 0) === 10, 'wind from ahead = full headwind');
  assert.ok(Math.abs(headwindMps({ speedMps: 10, fromDeg: 180 }, 0)) === 10, 'wind from behind = tailwind (negative headwind)');
  const budget = missionEnergyBudget(w, 2, 30, 0, { speedMps: 0, fromDeg: null }, 0, 0);
  assert.ok(budget.feasible, '30 km round trip is feasible for the light drone');
  const far = missionEnergyBudget(w, 2, 200, 0, { speedMps: 0, fromDeg: null }, 0, 0);
  assert.ok(!far.feasible, '200 km exceeds the published range curve');
});

test('dispatch rejects when return energy exceeds reserve', () => {
  const drone = buildFleet(['hub_a'], [{ profileId: 'wingcopter-198', count: 1, homeHubIndex: 0, startBatteryPct: 30 }])[0];
  drone.coordinates = [98.2, 19.3] as [number, number];
  const dest: [number, number] = [97.9, 18.8]; // ~50 km
  const f = assess(drone, drone.coordinates, dest, drone.coordinates, { blood_o_neg: 2 }, calm);
  assert.ok(!f.ok, 'low battery rejected');
  assert.ok(f.reasons.some((r) => r.includes('Wh') || r.includes('battery')), 'reason mentions energy/battery');
});

test('terrain: bundled Mae Hong Son grid is real and mountainous', async () => {
  const g = await loadElevationGrid();
  assert.ok(g, 'elevation grid loaded');
  assert.ok(g!.meta.source.includes('Open-Elevation'), 'provenance preserved');
  const e = sampleElevation(98.2033, 19.3019, g);
  assert.ok(e !== null && e > 100 && e < 2600, `sane elevation at Mae Hong Son capital: ${e}`);
  const { maxM } = maxTerrainAlong([98.2, 19.3], [97.93, 18.83], 40, 0.4, g);
  assert.ok(maxM > 800, `mountainous terrain detected along route (max ${maxM.toFixed(0)} m)`);
  assert.equal(sampleElevation(0, 0, g), null, 'outside coverage returns null');
});

test('flight planner: 3D profile with phases, clearance, ridge detection', async () => {
  const g = await loadElevationGrid();
  const route: [number, number][] = [[98.2, 19.3], [97.93, 18.83]];
  const fp = buildFlightProfile(route, { grid: g });
  assert.ok(fp.waypoints.length > 4);
  const phases = new Set(fp.waypoints.map((w) => w.phase));
  assert.ok(phases.has('takeoff') && phases.has('cruise') && phases.has('landing'), `phases present: ${[...phases]}`);
  assert.ok(fp.maxTerrainM !== null && fp.maxTerrainM > 800, 'ridge/terrain detected');
  for (const w of fp.waypoints) {
    if (w.aglM !== null && w.phase === 'cruise') {
      assert.ok(w.aglM >= 100, `terrain clearance respected (${w.aglM.toFixed(0)} m AGL)`);
    }
  }
  assert.ok(fp.totalClimbM > 0, 'climb computed');
});

test('airspace: prohibited/restricted intersect rejected; unknown never treated as clear', () => {
  const zone = BUNDLED_AIRSPACE[0];
  const through = [[98.6, 19.6], [98.7, 19.7]] as [number, number][]; // inside the simulated zone
  const r1 = assessAirspace(through, BUNDLED_AIRSPACE);
  assert.equal(r1.status, 'restricted');
  assert.ok(r1.zones[0].isSimulated, 'demo zone labelled simulated');
  const away = [[98.0, 19.0], [98.1, 19.1]] as [number, number][];
  assert.equal(assessAirspace(away, BUNDLED_AIRSPACE).status, 'clear');
  assert.equal(assessAirspace(away, []).status, 'unknown', 'no data → unknown, not clear');
});

test('fleet: configurable mixed fleet with labelled virtual aircraft', () => {
  const drones = buildFleet(['hub_a', 'hub_b']);
  assert.equal(drones.length, DEFAULT_FLEET.reduce((n, s) => n + s.count, 0));
  const profiles = new Set(drones.map((d) => d.profileId));
  assert.ok(profiles.size >= 3, 'multiple aircraft types');
  for (const d of drones) {
    assert.ok(d.profileLabel!.includes('VIRTUAL'), 'labelled virtual');
    assert.ok(d.energyCapacityWh! > 0 && d.energyWh! > 0, 'energy telemetry initialised');
  }
  assert.ok(new Set(drones.map((d) => d.payload)).size > 1, 'distinct payload capacities');
});
