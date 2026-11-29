// Fix 3 acceptance: climb energy comes from the TERRAIN MAX along the leg
// (+ cruise AGL), not endpoint deltas. Old code (endpoint delta only) fails this.
import test from 'node:test';
import assert from 'node:assert/strict';
import { climbBudgetM, setElevationGrid, type ElevationGrid } from '../src/engine/terrain.ts';
import { assess } from '../src/engine/dispatch.ts';
import { getProfile } from '../src/shared/droneProfiles.ts';
import type { Drone, WeatherState } from '../src/shared/types.ts';

/** Synthetic grid: flat 200 m endpoints with a 1500 m ridge in the middle. */
function ridgeGrid(): ElevationGrid {
  const lats = [19.0, 19.01, 19.02];
  const lons = [98.0, 98.01, 98.02];
  const elevation = lats.flatMap((_, i) => lons.map((_, j) => (i === 1 && j === 1 ? 1500 : 200)));
  return {
    region: 'synthetic-ridge', bbox: [98.0, 19.0, 98.02, 19.02],
    lats, lons, elevation,
    meta: { source: 'test fixture', status: 'simulated', isSimulated: true },
  };
}

function flatGrid(): ElevationGrid {
  const g = ridgeGrid();
  g.elevation = g.elevation.map(() => 200);
  return g;
}

const drone = (): Drone => ({
  id: 'd', name: 'D', homeHubId: 'hub', coordinates: [98.0, 19.0],
  battery: 100, payload: 30, range: 220, cruiseSpeedKmh: 54, status: 'idle',
  currentMissionId: null, profileId: 'flycart-30',
});
const weather: WeatherState = { windKmh: 0, windFromDeg: null, storms: [], warnings: [] };

test('climb budget uses terrain max: ridge between low endpoints is climbed', () => {
  const ridge = climbBudgetM([98.0, 19.0], [98.02, 19.02], 3, 120, ridgeGrid());
  assert.ok(Math.abs(ridge.terrainMaxM! - 1500) < 0.01);
  // must climb to 1500 + 120 above the 200 m departure ground = 1420 m
  assert.ok(ridge.climbM >= 1400, `climbM=${ridge.climbM} should budget the ridge, not endpoint delta (0)`);
  assert.equal(ridge.coverageMissing, false);
  // old endpoint-delta behaviour would give climbM = 0 — this is the regression guard
  assert.ok(ridge.climbM > 0);
});

test('climb budget: flat terrain → small climb; no coverage → flagged fallback', () => {
  const flat = climbBudgetM([98.0, 19.0], [98.02, 19.02], 3, 120, flatGrid());
  assert.equal(flat.climbM, 120); // just the AGL above flat ground
  const none = climbBudgetM([98.0, 19.0], [98.02, 19.02], 3, 120, null);
  assert.equal(none.coverageMissing, true, 'no grid → flagged approximation, not silent zeros');
});

test('dispatch energy budget is higher over a ridge than over flat ground (same endpoints)', () => {
  const origin = [98.0, 19.0] as [number, number];
  const dest = [98.02, 19.02] as [number, number];
  setElevationGrid(ridgeGrid());
  const fRidge = assess(drone(), origin, dest, origin, { iv_fluids: 5 }, weather);
  setElevationGrid(flatGrid());
  const fFlat = assess(drone(), origin, dest, origin, { iv_fluids: 5 }, weather);
  setElevationGrid(null);
  assert.ok(fRidge.energyBudgetWh! > fFlat.energyBudgetWh! + 50,
    `ridge ${fRidge.energyBudgetWh} Wh should exceed flat ${fFlat.energyBudgetWh} Wh`);
});
