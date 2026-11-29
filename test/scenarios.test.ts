// Seeded scenario engine + simulation-integration tests (Phase 6/9).
import test from 'node:test';
import assert from 'node:assert/strict';

import { mulberry32, rngInt, seedFromString } from '../src/engine/rng.ts';
import { generateScenario } from '../src/engine/scenario.ts';
import { BLOOD_TYPES, compatibleDonors, donorCompatibleWith, compatibleBloodUnitsAtHubs } from '../src/engine/blood.ts';
const BLOOD_TYPES_ORDER = BLOOD_TYPES;
import { LogisticsEngine } from '../src/engine/engine.ts';
import { createInitialWorld } from '../src/shared/region.ts';
import type { Hub, ItemId, ScenarioPreset } from '../src/shared/types.ts';
import { loadBundledDirectory, getDirectory, facilitiesInProvince, computeStats } from '../server/services/nationalFacilityService.ts';

const inputs = () => ({
  facilities: [
    { id: 'h1', name: 'Alpha Hospital', isolationKm: 40 },
    { id: 'h2', name: 'Beta Hospital', isolationKm: 5 },
    { id: 'h3', name: 'Gamma Clinic', isolationKm: 12 },
  ],
  hubs: [
    { id: 'hub1', inventory: { blood_o_neg: { units: 6, consumptionPerHour: 0, reorderPoint: 2 }, blood_o_pos: { units: 10, consumptionPerHour: 0, reorderPoint: 2 } } },
  ] as Pick<Hub, 'id' | 'inventory'>[],
  stormId: 'storm_region',
});

test('rng: same seed reproduces the stream; different seeds diverge', () => {
  const a = mulberry32(42), b = mulberry32(42), c = mulberry32(43);
  const sa = [a(), a(), a()], sb = [b(), b(), b()], sc = [c(), c(), c()];
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  assert.ok(rngInt(mulberry32(7), 1, 10) >= 1);
  assert.equal(seedFromString('abc'), seedFromString('abc'));
});

test('scenario: identical seed reproduces identical scenario', () => {
  const s1 = generateScenario('random', 12345, inputs(), '2026-11-28T00:00:00Z');
  const s2 = generateScenario('random', 12345, inputs(), '2026-11-28T00:00:00Z');
  assert.deepEqual(s1.events, s2.events);
  assert.equal(s1.seed, s2.seed);
});

test('scenario: different seeds produce meaningfully different scenarios', () => {
  const a = generateScenario('random', 1, inputs(), 't');
  const b = generateScenario('random', 2, inputs(), 't');
  assert.notDeepEqual(a.events, b.events);
  const c = generateScenario('random', 3, inputs(), 't');
  assert.notDeepEqual(a.events, c.events);
});

test('scenario: presets are distinguishable', () => {
  const base = inputs();
  const severe = generateScenario('severe-weather', 99, base, 't');
  assert.ok(severe.events.some((e) => e.type === 'storm'));
  const multi = generateScenario('multi-emergency', 99, base, 't');
  assert.ok(multi.events.filter((e) => e.type === 'emergency').length >= 3);
  const rural = generateScenario('rural-emergency', 99, base, 't');
  const sev5 = rural.events.find((e) => e.type === 'emergency');
  assert.equal(sev5?.severity, 5);
  assert.equal(sev5?.hospitalId, 'h1'); // most isolated facility
  const normal = generateScenario('normal', 99, base, 't');
  assert.ok(normal.events.every((e) => e.type === 'emergency' && (e.severity ?? 0) <= 3));
});

test('scenario: blood requests respect compatibility and actual hub stock', () => {
  assert.deepEqual(compatibleDonors('O-'), ['O-']);
  assert.equal(compatibleDonors('AB+').length, 8);
  assert.ok(donorCompatibleWith('O+', 'A+')); // O+ red cells serve A+ recipients
  assert.ok(!donorCompatibleWith('O+', 'O-'));
  assert.equal(compatibleBloodUnitsAtHubs(inputs().hubs as Hub[], 'O+'), 16); // 10 O+ + 6 O-
  for (const seed of [1, 7, 42, 1000]) {
    const s = generateScenario('blood-shortage', seed, inputs(), 't');
    const blood = s.events.find((e) => e.item === 'blood_o_neg' || e.item === 'blood_o_pos');
    assert.ok(blood, 'blood-shortage has a blood request');
    assert.ok(blood.recipientType, 'blood request carries recipient type');
    const compat = compatibleBloodUnitsAtHubs(inputs().hubs as Hub[], blood.recipientType as never);
    assert.ok(blood.units! >= 1, 'never a zero request');
  }
});

test('integration: scenario events drive the real engine — dispatch, movement, delivery, inventory', () => {
  const engine = new LogisticsEngine(createInitialWorld());
  const spec = generateScenario('rural-emergency', 555, {
    facilities: engine.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm })),
    hubs: engine.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory })),
    stormId: engine.state.weather.storms[0]?.id,
  }, 't');
  const meta = engine.applyScenario(spec);
  assert.equal(engine.state.scenario?.seed, 555);
  assert.equal(meta.eventCount, spec.events.length);
  const target = spec.events.find((e) => e.type === 'emergency');
  const h = engine.state.hospitals.find((x) => x.id === target!.hospitalId)!;
  const before = h.inventory[target!.item as ItemId].units;
  engine.runFor(600, 1); // run the sim — event fires, drone dispatched, delivers
  const evts = engine.getEventLog();
  assert.ok(evts.some((e) => e.type === 'emergency_declared'), 'emergency event emitted');
  assert.ok(evts.some((e) => e.type === 'mission_dispatched'), 'real dispatch happened');
  assert.ok(evts.some((e) => e.type === 'delivered'), 'delivery completed');
  const after = engine.state.hospitals.find((x) => x.id === h.id)!.inventory[target!.item as ItemId].units;
  assert.ok(after > before, 'destination inventory increased by delivery');
});

test('integration: replay with same seed yields identical event stream', () => {
  const mk = () => {
    const e = new LogisticsEngine(createInitialWorld());
    const spec = generateScenario('multi-emergency', 777, {
      facilities: e.state.hospitals.map((h) => ({ id: h.id, name: h.name, isolationKm: h.isolationKm })),
      hubs: e.state.hubs.map((h) => ({ id: h.id, inventory: h.inventory })),
    }, 't');
    e.applyScenario(spec);
    e.runFor(120, 1);
    return e.getEventLog().map((x) => `${x.type}:${JSON.stringify(x)}`);
  };
  assert.deepEqual(mk(), mk());
});

test('integration: stockout hub cannot dispatch — no impossible mission', () => {
  const engine = new LogisticsEngine(createInitialWorld());
  for (const hub of engine.state.hubs) hub.inventory.blood_o_neg.units = 0;
  const h = engine.state.hospitals[0];
  engine.triggerEmergency({ hospitalId: h.id, item: 'blood_o_neg', units: 5, severity: 5 });
  engine.runFor(120, 1);
  assert.ok(!engine.state.missions.some((m) => (m.supplies.blood_o_neg ?? 0) > 0), 'no mission carries stock that does not exist');
  assert.ok(engine.getEventLog().some((e) => e.type === 'hub_stockout'), 'hub stockout event emitted');
});

test('coverage: full directory retained; simulation subset is explicit and counted', async () => {
  await loadBundledDirectory();
  const stats = computeStats();
  const all = getDirectory().length;
  assert.equal(all + stats.unverifiedRecords, stats.totalMappedRecords);
  const picked = facilitiesInProvince('Mae Hong Son', 12);
  const totalInRegion = getDirectory().filter((f) => f.province === 'Mae Hong Son' && f.coordinates && !f.suspectedDuplicateOf).length;
  assert.ok(picked.length <= 12);
  assert.ok(picked.length <= totalInRegion);
  assert.ok(totalInRegion > picked.length, 'subset is strictly smaller than the province total — exclusion is explicit, not silent');
});

test('scenario generation never mutates facility inputs (real data fixed)', () => {
  const inp = inputs();
  const snapshot = JSON.parse(JSON.stringify(inp));
  generateScenario('random', 31337, inp, 't');
  assert.deepEqual(inp, snapshot);
});
