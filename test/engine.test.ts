import test from 'node:test';
import assert from 'node:assert/strict';
import { LogisticsEngine, createInitialWorld } from '../src/engine/index.ts';
import { haversineKm, pathDistanceKm, planRoute, pathHitsStorm, alongPath } from '../src/engine/geo.ts';
import { assess, chooseAssignment, roadMinutes, triagePriority, BATTERY_RESERVE_PCT } from '../src/engine/dispatch.ts';
import { hoursUntilStockout, shortageRisks, supplyWeightKg, urgencyOf } from '../src/engine/inventory.ts';
import type { Drone, EngineEvent, StormCell } from '../src/shared/types.ts';

const MHS: [number, number] = [97.9667, 19.3015];
const PAI: [number, number] = [98.4377, 19.3615];

test('geo: haversine Mae Hong Son->Pai is ~50 km; alongPath endpoints sane', () => {
  const d = haversineKm(MHS, PAI);
  assert.ok(d > 40 && d < 60, `distance ${d}`);
  const path = planRoute(MHS, PAI, []);
  assert.equal(path.length, 2);
  assert.ok(alongPath(path, 0).point[0] === MHS[0]);
  assert.ok(alongPath(path, d).done);
  assert.ok(pathDistanceKm(path) >= d - 1e-6);
});

test('geo: route avoids an active storm on the direct line', () => {
  const storm: StormCell = { id: 's', label: 's', center: [98.2, 19.331], radiusKm: 14, windKmh: 60, active: true };
  const direct = planRoute(MHS, PAI, []);
  assert.ok(pathHitsStorm(direct, storm), 'direct line should hit the storm');
  const routed = planRoute(MHS, PAI, [storm]);
  assert.ok(!pathHitsStorm(routed, storm), 'planned route must avoid the storm');
  assert.ok(pathDistanceKm(routed) > pathDistanceKm(direct), 'detour is longer');
});

test('inventory: stockout math and urgency', () => {
  assert.equal(hoursUntilStockout(2, 0.4), 5);
  assert.equal(hoursUntilStockout(5, 0), Infinity);
  const w = createInitialWorld();
  const maeLaNoi = w.hospitals.find((h) => h.id === 'mae_la_noi_hospital')!;
  const risks = shortageRisks(maeLaNoi);
  assert.ok(risks.some((r) => r.item === 'insulin' && r.hoursLeft === 5));
  assert.ok(urgencyOf(maeLaNoi) > 0.3);
  assert.ok(supplyWeightKg({ blood_o_neg: 6 }) > 2.5 && supplyWeightKg({ blood_o_neg: 6 }) < 3);
});

test('dispatch: triage priority rises with severity and urgency', () => {
  const w = createInitialWorld();
  const pai = w.hospitals.find((h) => h.id === 'pai_hospital')!;
  pai.urgency = 1;
  const low = triagePriority({ hospitalId: pai.id, supplies: { insulin: 2 }, severity: 1, kind: 'predictive', note: '' }, pai);
  const high = triagePriority({ hospitalId: pai.id, supplies: { blood_o_neg: 6 }, severity: 5, kind: 'emergency', note: '' }, pai);
  assert.ok(high > low);
  assert.ok(high <= 100);
});

test('dispatch: feasibility rejects overweight and out-of-range drones', () => {
  const w = createInitialWorld();
  const base = w.drones[0];
  const heavy: Drone = { ...base, payload: 0.5 };
  const r1 = assess(heavy, MHS, PAI, MHS, { blood_o_neg: 6 }, w.weather);
  assert.equal(r1.ok, false);
  assert.ok(r1.reasons.some((r) => r.includes('payload')));
  const far: [number, number] = [70.0, 33.0];
  const r2 = assess({ ...base, range: 40 }, MHS, far, MHS, { insulin: 2 }, w.weather);
  assert.equal(r2.ok, false);
  const ok = assess(base, MHS, PAI, MHS, { blood_o_neg: 6 }, w.weather);
  assert.equal(ok.ok, true, ok.reasons.join('; '));
  assert.ok(ok.batteryNeededPct > BATTERY_RESERVE_PCT);
  assert.ok(ok.etaMin > 15 && ok.etaMin < 90);
});

test('dispatch: chooseAssignment picks a feasible drone and respects hub stock', () => {
  const w = createInitialWorld();
  const a = chooseAssignment(w.hubs, w.drones, PAI, { blood_o_neg: 6 }, w.weather);
  assert.ok(a);
  assert.equal(a!.hub.id, 'hub_maehongson'); // nearest hub with stock
  assert.ok(a!.f.ok);
  // drain Mae Hong Son's O- stock below request -> falls back to Chiang Mai hub
  w.hubs.find((h) => h.id === 'hub_maehongson')!.inventory.blood_o_neg.units = 1;
  const b = chooseAssignment(w.hubs, w.drones, PAI, { blood_o_neg: 6 }, w.weather);
  assert.ok(b);
  assert.equal(b!.hub.id, 'hub_chiangmai');
  // drain both hubs -> honestly no assignment
  w.hubs.find((h) => h.id === 'hub_chiangmai')!.inventory.blood_o_neg.units = 0;
  const c = chooseAssignment(w.hubs, w.drones, PAI, { blood_o_neg: 6 }, w.weather);
  assert.equal(c, null);
});

test('engine: predictive layer auto-dispatches insulin to Mae La Noi within the horizon', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.runFor(10);
  const predicted = events.find((x) => x.type === 'shortage_predicted' && x.hospitalId === 'mae_la_noi_hospital');
  assert.ok(predicted, 'expected a shortage_predicted event for maeLaNoi');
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
  e.triggerFlood({ hospitalId: 'pai_hospital', cause: 'flood' });
  const before = e.state.hospitals.find((h) => h.id === 'pai_hospital')!.inventory.blood_o_neg.units;
  e.triggerEmergency({ hospitalId: 'pai_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'MCI' });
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
  e.activateStorm('storm_pai_corridor');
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
  const after = e.state.hospitals.find((h) => h.id === 'pai_hospital')!.inventory.blood_o_neg.units;
  assert.ok(after > before, `hospital stock increased (${before} -> ${after})`);
  const delivered = events.find((x) => x.type === 'delivered' && x.mission.id === mission!.id);
  if (!delivered || delivered.type !== 'delivered') assert.fail('expected delivered event for emergency mission');
  assert.equal(delivered.roadMinutes, null, 'road cut off -> null road time');
  assert.equal(delivered.timeSavedMin, null);
  assert.ok(drone.battery >= 0);
  // battery never planned below reserve at dispatch time
  const a = assess(drone, MHS, PAI, MHS, { blood_o_neg: 6 }, e.state.weather);
  assert.ok(a.batteryNeededPct >= BATTERY_RESERVE_PCT);
});

test('engine: delivery with road open reports positive time saved', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.triggerEmergency({ hospitalId: 'khun_yuam_hospital', item: 'antivenom', units: 3, severity: 4, note: 'snake bite' });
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
  assert.equal(roadMinutes(MHS, PAI, false), null);
  const r = roadMinutes(MHS, PAI, true)!;
  const km = haversineKm(MHS, PAI) * 1.7;
  assert.ok(Math.abs(r - (km / 30) * 60) < 1e-6);
});

test('engine: diversion preempts a lower-priority mission for a critical emergency', () => {
  const w = createInitialWorld();
  const e = new LogisticsEngine(w);
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  // occupy both Mae Hong Son drones with low-priority work at nearby Khun Yuam
  // (Chiang Mai drones cannot reach these northern targets within battery reserve)
  e.triggerEmergency({ hospitalId: 'khun_yuam_hospital', item: 'morphine', units: 2, severity: 1, note: 'low' });
  e.tick(1);
  e.triggerEmergency({ hospitalId: 'khun_yuam_hospital', item: 'iv_fluids', units: 2, severity: 1, note: 'low2' });
  e.tick(1);
  // critical emergency at Mae La Noi — only reachable from Mae Hong Son, all its drones busy
  e.triggerEmergency({ hospitalId: 'mae_la_noi_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'critical' });
  e.runFor(3);
  const diverted = events.find((x) => x.type === 'mission_diverted');
  assert.ok(diverted, 'expected a diversion event once drones were busy');
});
