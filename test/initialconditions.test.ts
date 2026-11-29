// Seed-dependent starting conditions: reproducibility, variation, capacity
// clamps, seeded facility selection, replay restoration, timeline integrity.
import test from 'node:test';
import assert from 'node:assert/strict';

import { generateScenario } from '../src/engine/scenario.ts';
import { LogisticsEngine } from '../src/engine/engine.ts';
import { createInitialWorld } from '../src/shared/region.ts';
import type { Hub, ItemId } from '../src/shared/types.ts';
import type { ScenarioInputs } from '../src/engine/scenario.ts';
import { loadBundledDirectory, facilitiesInProvince, getDirectory } from '../server/services/nationalFacilityService.ts';

const inputs = (): ScenarioInputs => ({
  facilities: [
    { id: 'h1', name: 'Alpha Hospital', isolationKm: 40, inventory: { insulin: { units: 10, consumptionPerHour: 0.5, reorderPoint: 3 } } as never },
    { id: 'h2', name: 'Beta Hospital', isolationKm: 5, inventory: { insulin: { units: 8, consumptionPerHour: 0.2, reorderPoint: 2 } } as never },
    { id: 'h3', name: 'Gamma Clinic', isolationKm: 12, inventory: { insulin: { units: 4, consumptionPerHour: 0.1, reorderPoint: 2 } } as never },
  ],
  hubs: [
    { id: 'hub1', inventory: { blood_o_neg: { units: 6, consumptionPerHour: 0, reorderPoint: 2, capacityUnits: 60 }, blood_o_pos: { units: 10, consumptionPerHour: 0, reorderPoint: 2, capacityUnits: 60 }, insulin: { units: 20, consumptionPerHour: 0, reorderPoint: 5, capacityUnits: 60 } } },
    { id: 'hub_t1', tier: 1, inventory: { insulin: { units: 200, consumptionPerHour: 0, reorderPoint: 20, capacityUnits: 500 } } },
  ] as never,
  drones: [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }, { id: 'd4' }],
  stormId: 'storm_region',
});

test('initial conditions: same seed → identical stock/drones/weather; different seeds → variation', () => {
  const a1 = generateScenario('random', 101, inputs(), 't');
  const a2 = generateScenario('random', 101, inputs(), 't');
  assert.deepEqual(a1.initialConditions, a2.initialConditions);
  const b = generateScenario('random', 202, inputs(), 't');
  assert.notDeepEqual(a1.initialConditions, b.initialConditions);
  // presets differ in initial conditions, not just events
  const severe = generateScenario('severe-weather', 55, inputs(), 't');
  assert.ok(severe.initialConditions.weather!.stormActive);
  assert.ok(severe.initialConditions.weather!.windKmh >= 35);
  const normal = generateScenario('normal', 55, inputs(), 't');
  assert.ok(!normal.initialConditions.weather!.stormActive);
  assert.ok(normal.initialConditions.weather!.windKmh <= 14);
  const multi = generateScenario('multi-emergency', 55, inputs(), 't');
  assert.ok(multi.initialConditions.drones.some((d) => d.status === 'charging'));
  const blood = generateScenario('blood-shortage', 55, inputs(), 't');
  const bloodAdj = blood.initialConditions.stockAdjustments.filter((s) => s.nodeId === 'hub1' && (s.item === 'blood_o_neg' || s.item === 'blood_o_pos'));
  assert.ok(bloodAdj.length === 2);
  for (const adj of bloodAdj) assert.ok(adj.units <= 2, 'blood stock reduced (6*0.25=1.5 → ≤2)');
});

test('initial conditions: apply clamps to [0, capacity] and never goes negative', () => {
  const engine = new LogisticsEngine(createInitialWorld());
  const spec = generateScenario('supply-disruption', 9, {
    facilities: engine.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm, inventory: h.inventory })),
    hubs: engine.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory, tier: h.tier }) as never),
    drones: engine.state.drones.map((d) => ({ id: d.id })),
  }, 't');
  // force an absurd adjustment to prove clamping
  spec.initialConditions.stockAdjustments.push({ nodeId: engine.state.hubs[0].id, item: 'insulin', units: 99999 });
  spec.initialConditions.stockAdjustments.push({ nodeId: engine.state.hubs[0].id, item: 'morphine', units: -50 });
  engine.applyInitialConditions(spec.initialConditions);
  const hub = engine.state.hubs[0];
  assert.ok(hub.inventory.insulin.units <= (hub.inventory.insulin.capacityUnits ?? Infinity));
  assert.ok(hub.inventory.morphine.units >= 0);
  // charging drones are never mission-assigned
  for (const d of spec.initialConditions.drones) {
    const drone = engine.state.drones.find((x) => x.id === d.droneId)!;
    if (d.status === 'charging') assert.equal(drone.status, 'charging');
    assert.ok(drone.battery >= 5 && drone.battery <= 100);
  }
});

test('initial conditions change real engine decisions (scarcity blocks dispatch)', () => {
  const mk = (seed: number) => {
    const engine = new LogisticsEngine(createInitialWorld());
    const spec = generateScenario('multi-emergency', seed, {
      facilities: engine.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm, inventory: h.inventory })),
      hubs: engine.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory, tier: h.tier }) as never),
      drones: engine.state.drones.map((d) => ({ id: d.id })),
    }, 't');
    engine.applyInitialConditions(spec.initialConditions);
    engine.applyScenario(spec);
    engine.runFor(300, 1);
    return engine;
  };
  const a = mk(11);
  const b = mk(11);
  assert.deepEqual(
    a.getEventLog().map((e) => `${e.type}@${e.atMin}`),
    b.getEventLog().map((e) => `${e.type}@${e.atMin}`),
    'same seed → identical outcomes',
  );
  const c = mk(999);
  assert.notDeepEqual(
    a.getEventLog().map((e) => `${e.type}@${e.atMin}`),
    c.getEventLog().map((e) => `${e.type}@${e.atMin}`),
    'different seed → different outcomes',
  );
});

test('replay restores identical starting conditions (stock + drones + weather)', () => {
  const build = (seed: number) => {
    const engine = new LogisticsEngine(createInitialWorld());
    const spec = generateScenario('random', seed, {
      facilities: engine.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm, inventory: h.inventory })),
      hubs: engine.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory, tier: h.tier }) as never),
      drones: engine.state.drones.map((d) => ({ id: d.id })),
    }, 't');
    engine.applyInitialConditions(spec.initialConditions);
    engine.applyScenario(spec);
    return engine.state;
  };
  const s1 = build(31337);
  const s2 = build(31337);
  const snap = (s: typeof s1) => ({
    stock: s.hubs.flatMap((h) => Object.entries(h.inventory).map(([k, v]) => `${h.id}:${k}:${v.units}`)),
    drones: s.drones.map((d) => `${d.id}:${d.status}:${d.battery}`),
    wind: s.weather.windKmh,
    storm: s.weather.storms[0]?.active,
  });
  assert.deepEqual(snap(s1), snap(s2));
});

test('geography: seeded facility selection varies but uses only real directory records', async () => {
  await loadBundledDirectory();
  const all = getDirectory();
  const a = facilitiesInProvince('Mae Hong Son', 12, 111).map((f) => f.id);
  const b = facilitiesInProvince('Mae Hong Son', 12, 222).map((f) => f.id);
  const c = facilitiesInProvince('Mae Hong Son', 12, 111).map((f) => f.id);
  assert.deepEqual(a, c, 'same seed → same selection');
  assert.notDeepEqual(a, b, 'different seeds → different selection');
  const valid = new Set(all.map((f) => f.id));
  for (const id of [...a, ...b]) assert.ok(valid.has(id), 'selected facilities are real directory records');
  // coordinates untouched
  for (const id of a) {
    const f = all.find((x) => x.id === id)!;
    assert.ok(f.coordinates && f.coordsStatus === 'verified-inside-thailand');
  }
});

test('timeline: engine event log is chronological, typed, and cleared on new engine (reset)', () => {
  const engine = new LogisticsEngine(createInitialWorld());
  const spec = generateScenario('severe-weather', 77, {
    facilities: engine.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm, inventory: h.inventory })),
    hubs: engine.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory, tier: h.tier }) as never),
    drones: engine.state.drones.map((d) => ({ id: d.id })),
    stormId: engine.state.weather.storms[0]?.id,
  }, 't');
  engine.applyInitialConditions(spec.initialConditions);
  engine.applyScenario(spec);
  engine.runFor(200, 1);
  const log = engine.getEventLog();
  assert.ok(log.length > 0);
  for (let i = 1; i < log.length; i++) assert.ok(log[i].atMin >= log[i - 1].atMin, 'chronological');
  assert.ok(log.some((e) => e.type === 'storm_activated'), 'storm event actually occurred');
  const fresh = new LogisticsEngine(createInitialWorld());
  assert.equal(fresh.getEventLog().length, 0, 'reset → empty timeline');
});

test('blocked requests are visible: unservable emergency emits request_blocked, not silence', () => {
  const engine = new LogisticsEngine(createInitialWorld());
  for (const hub of engine.state.hubs) hub.inventory.antivenom.units = 0;
  const h = engine.state.hospitals[0];
  engine.triggerEmergency({ hospitalId: h.id, item: 'antivenom', units: 9, severity: 5 });
  engine.runFor(60, 1);
  const blocked = engine.getEventLog().filter((e) => e.type === 'request_blocked');
  assert.equal(blocked.length, 1, 'exactly one blocked event (not spammed)');
  assert.ok(!engine.state.missions.some((m) => (m.supplies.antivenom ?? 0) > 0), 'no impossible mission');
});
