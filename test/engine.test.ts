import test from 'node:test';
import assert from 'node:assert/strict';
import { LogisticsEngine, createInitialWorld } from '../src/engine/index.ts';
import { haversineKm, pathDistanceKm, planRoute, pathHitsStorm, alongPath } from '../src/engine/geo.ts';
import { assess, chooseAssignment, roadMinutes, triagePriority, BATTERY_RESERVE_PCT } from '../src/engine/dispatch.ts';
import { hoursUntilStockout, shortageRisks, supplyWeightKg, urgencyOf } from '../src/engine/inventory.ts';
import type { Drone, EngineEvent, StormCell } from '../src/shared/types.ts';

const SKARDU: [number, number] = [75.6333, 35.2972];
const KHAPLU: [number, number] = [76.2, 35.9167];

test('geo: haversine Skardu->Khaplu is ~86 km; alongPath endpoints sane', () => {
  const d = haversineKm(SKARDU, KHAPLU);
  assert.ok(d > 75 && d < 95, `distance ${d}`);
  const path = planRoute(SKARDU, KHAPLU, []);
  assert.equal(path.length, 2);
  assert.ok(alongPath(path, 0).point[0] === SKARDU[0]);
  assert.ok(alongPath(path, d).done);
  assert.ok(pathDistanceKm(path) >= d - 1e-6);
});

test('geo: route avoids an active storm on the direct line', () => {
  const storm: StormCell = { id: 's', label: 's', center: [75.93, 35.63], radiusKm: 16, windKmh: 60, active: true };
  const direct = planRoute(SKARDU, KHAPLU, []);
  assert.ok(pathHitsStorm(direct, storm), 'direct line should hit the storm');
  const routed = planRoute(SKARDU, KHAPLU, [storm]);
  assert.ok(!pathHitsStorm(routed, storm), 'planned route must avoid the storm');
  assert.ok(pathDistanceKm(routed) > pathDistanceKm(direct), 'detour is longer');
});

test('inventory: stockout math and urgency', () => {
  assert.equal(hoursUntilStockout(2, 0.4), 5);
  assert.equal(hoursUntilStockout(5, 0), Infinity);
  const w = createInitialWorld();
  const hushe = w.hospitals.find((h) => h.id === 'hushe_clinic')!;
  const risks = shortageRisks(hushe);
  assert.ok(risks.some((r) => r.item === 'insulin' && r.hoursLeft === 5));
  assert.ok(urgencyOf(hushe) > 0.3);
  assert.ok(supplyWeightKg({ blood_o_neg: 6 }) > 2.5 && supplyWeightKg({ blood_o_neg: 6 }) < 3);
});

test('dispatch: triage priority rises with severity and urgency', () => {
  const w = createInitialWorld();
  const khaplu = w.hospitals.find((h) => h.id === 'khaplu_clinic')!;
  khaplu.urgency = 1;
  const low = triagePriority({ hospitalId: khaplu.id, supplies: { insulin: 2 }, severity: 1, kind: 'predictive', note: '' }, khaplu);
  const high = triagePriority({ hospitalId: khaplu.id, supplies: { blood_o_neg: 6 }, severity: 5, kind: 'emergency', note: '' }, khaplu);
  assert.ok(high > low);
  assert.ok(high <= 100);
});

test('dispatch: feasibility rejects overweight and out-of-range drones', () => {
  const w = createInitialWorld();
  const base = w.drones[0];
  const heavy: Drone = { ...base, payload: 0.5 };
  const r1 = assess(heavy, SKARDU, KHAPLU, SKARDU, { blood_o_neg: 6 }, w.weather);
  assert.equal(r1.ok, false);
  assert.ok(r1.reasons.some((r) => r.includes('payload')));
  const far: [number, number] = [70.0, 33.0];
  const r2 = assess({ ...base, range: 40 }, SKARDU, far, SKARDU, { insulin: 2 }, w.weather);
  assert.equal(r2.ok, false);
  const ok = assess(base, SKARDU, KHAPLU, SKARDU, { blood_o_neg: 6 }, w.weather);
  assert.equal(ok.ok, true, ok.reasons.join('; '));
  assert.ok(ok.batteryNeededPct > BATTERY_RESERVE_PCT);
  assert.ok(ok.etaMin > 30 && ok.etaMin < 90);
});

test('dispatch: chooseAssignment picks a feasible drone and respects hub stock', () => {
  const w = createInitialWorld();
  const a = chooseAssignment(w.hubs, w.drones, KHAPLU, { blood_o_neg: 6 }, w.weather);
  assert.ok(a);
  assert.equal(a!.hub.id, 'hub_skardu'); // nearest hub with stock
  assert.ok(a!.f.ok);
  // drain Skardu's O- stock below request -> no fallback: Gilgit is ~170 km
  // from Khaplu, beyond the X1's practical round-trip range
  w.hubs.find((h) => h.id === 'hub_skardu')!.inventory.blood_o_neg.units = 1;
  const b = chooseAssignment(w.hubs, w.drones, KHAPLU, { blood_o_neg: 6 }, w.weather);
  assert.equal(b, null);
});

test('engine: predictive layer auto-dispatches insulin to Hushe within the horizon', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.runFor(10);
  const predicted = events.find((x) => x.type === 'shortage_predicted' && x.hospitalId === 'hushe_clinic');
  assert.ok(predicted, 'expected a shortage_predicted event for hushe');
  const dispatched = events.find((x) => x.type === 'mission_dispatched');
  assert.ok(dispatched, 'expected a dispatch');
  if (dispatched?.type === 'mission_dispatched') {
    assert.equal(dispatched.mission.kind, 'predictive');
    assert.ok((dispatched.mission.supplies.insulin ?? 0) > 0);
  }
});

test('engine: full emergency scenario — flood + blood dispatch + storm reroute + delivery', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.runFor(5);
  e.triggerFlood({ hospitalId: 'khaplu_clinic', cause: 'flood' });
  const before = e.state.hospitals.find((h) => h.id === 'khaplu_clinic')!.inventory.blood_o_neg.units;
  e.triggerEmergency({ hospitalId: 'khaplu_clinic', item: 'blood_o_neg', units: 6, severity: 5, note: 'MCI' });
  e.tick(1);
  const mission = e.state.missions.find((m) => m.kind === 'emergency');
  assert.ok(mission, 'emergency mission created');
  assert.equal(mission!.status, 'active');
  const drone = e.state.drones.find((d) => d.id === mission!.droneId)!;
  assert.equal(drone.status, 'outbound');
  // hub stock was reserved at dispatch
  const hub = e.state.hubs.find((h) => h.id === mission!.originHubId)!;
  assert.ok(hub.inventory.blood_o_neg.units <= 34, 'hub stock decremented');

  // activate the storm mid-flight and force a reroute
  e.runFor(8);
  e.activateStorm('storm_karakoram');
  e.runFor(2);
  const reroute = events.find((x) => x.type === 'reroute');
  assert.ok(reroute, 'expected reroute event');
  assert.ok(!pathHitsStorm(mission!.route, e.state.weather.storms.find((s) => s.active)!));

  // fly until the emergency mission is delivered
  let guard = 0;
  while (guard < 400) {
    const cur = e.state.missions.find((m) => m.id === mission!.id);
    if (!cur || cur.status === 'delivered') break;
    e.tick(1);
    guard++;
  }
  assert.equal(e.state.missions.find((m) => m.id === mission!.id)!.status, 'delivered');
  const after = e.state.hospitals.find((h) => h.id === 'khaplu_clinic')!.inventory.blood_o_neg.units;
  assert.ok(after > before, `hospital stock increased (${before} -> ${after})`);
  const delivered = events.find((x) => x.type === 'delivered' && x.mission.id === mission!.id);
  if (!delivered || delivered.type !== 'delivered') assert.fail('expected delivered event for emergency mission');
  assert.equal(delivered.roadMinutes, null, 'road cut off -> null road time');
  assert.equal(delivered.timeSavedMin, null);
  assert.ok(drone.battery >= 0);
  // battery never planned below reserve at dispatch time
  const a = assess(drone, SKARDU, KHAPLU, SKARDU, { blood_o_neg: 6 }, e.state.weather);
  assert.ok(a.batteryNeededPct >= BATTERY_RESERVE_PCT);
});

test('engine: delivery with road open reports positive time saved', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.triggerEmergency({ hospitalId: 'shigar_clinic', item: 'antivenom', units: 3, severity: 4, note: 'snake bite' });
  let guard = 0;
  while (e.state.stats.deliveriesCompleted === 0 && guard < 400) {
    e.tick(1);
    guard++;
  }
  const delivered = events.find((x) => x.type === 'delivered');
  if (!delivered || delivered.type !== 'delivered') assert.fail('expected delivered event');
  assert.ok(delivered.roadMinutes !== null && delivered.roadMinutes > 60);
  assert.ok(delivered.timeSavedMin !== null && delivered.timeSavedMin > 0);
});

test('engine: roadMinutes null when cut off, ~1.7x circuity otherwise', () => {
  assert.equal(roadMinutes(SKARDU, KHAPLU, false), null);
  const r = roadMinutes(SKARDU, KHAPLU, true)!;
  const km = haversineKm(SKARDU, KHAPLU) * 1.7;
  assert.ok(Math.abs(r - (km / 30) * 60) < 1e-6);
});

test('engine: diversion preempts a lower-priority mission for a critical emergency', () => {
  const w = createInitialWorld();
  const e = new LogisticsEngine(w);
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  // occupy both Skardu drones with low-priority predictive work
  e.triggerEmergency({ hospitalId: 'hushe_clinic', item: 'insulin', units: 2, severity: 1, note: 'low' });
  e.tick(1);
  // now a critical emergency at khaplu; force all drones busy by dispatching more
  e.triggerEmergency({ hospitalId: 'shigar_clinic', item: 'morphine', units: 2, severity: 1, note: 'low2' });
  e.tick(1);
  e.triggerEmergency({ hospitalId: 'dassu_clinic', item: 'iv_fluids', units: 2, severity: 1, note: 'low3' });
  e.tick(1);
  e.triggerEmergency({ hospitalId: 'khaplu_clinic', item: 'blood_o_neg', units: 6, severity: 5, note: 'critical' });
  e.runFor(3);
  const diverted = events.find((x) => x.type === 'mission_diverted');
  assert.ok(diverted, 'expected a diversion event once drones were busy');
});
