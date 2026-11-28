// ============================================================================
// LIFELINE headless demo — run with: npm run sim
// Rehearses the exact judge scenario end-to-end (Thailand, Mae Hong Son).
// ALL DATA IS SIMULATED except facility geography (OSM-verified).
// ============================================================================
import { LogisticsEngine } from '../engine/engine.ts';
import { CATALOG, shortageRisks } from '../engine/inventory.ts';
import { haversineKm } from '../engine/geo.ts';
import { roadMinutes } from '../engine/dispatch.ts';
import type { EngineEvent, ItemId } from '../shared/types.ts';

const fmtMin = (m: number): string => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
const clock = (m: number): string => `T+${fmtMin(m)}`;

const engine = new LogisticsEngine();
const events: EngineEvent[] = [];
engine.subscribe((e) => events.push(e));

const say = (s = '') => console.log(s);
const hr = (s: string) => say(`\n=== ${s} ${'='.repeat(Math.max(0, 70 - s.length))}`);

say('LIFELINE — intelligent medical logistics network (SIMULATED DEMO)');
say('Country: Thailand. Pilot region: Mae Hong Son Province (mountainous, remote communities).');

// ---------------------------------------------------------------- network
hr('1. OPERATIONAL NETWORK');
for (const hub of engine.state.hubs) {
  say(`  HUB  ${hub.name} @ ${hub.coordinates.join(', ')}${hub.hypothetical ? ' [hypothetical]' : ''}`);
  for (const d of engine.state.drones.filter((d) => d.homeHubId === hub.id)) {
    say(`       ${d.name}: battery ${d.battery.toFixed(0)}%, payload ${d.payload} kg, range ${d.range} km, ${d.status}`);
  }
}
for (const h of engine.state.hospitals) {
  const risks = shortageRisks(h).map((r) => `${r.label} stockout in ${r.hoursLeft.toFixed(1)}h`).join('; ');
  say(`  ${h.kind.toUpperCase().padEnd(8)} ${h.name} @ ${h.coordinates.join(', ')}  road:${h.roadAccess ? 'open' : 'CUT'}${risks ? `  RISK: ${risks}` : ''}`);
}

// ---------------------------------------------------------------- baseline
hr('2. AUTONOMOUS BASELINE (t+0 to t+30m) — predictive layer running');
engine.runFor(30);
for (const e of events.filter((e) => e.type === 'shortage_predicted')) {
  if (e.type === 'shortage_predicted') {
    const h = engine.state.hospitals.find((x) => x.id === e.hospitalId);
    say(`  ${clock(e.atMin)} PREDICTED SHORTAGE: ${CATALOG[e.item as ItemId].label} at ${h?.name} in ${e.hoursLeft.toFixed(1)}h -> resupply queued`);
  }
}
for (const e of events.filter((e) => e.type === 'mission_dispatched')) {
  if (e.type === 'mission_dispatched') say(`  ${clock(e.atMin)} DISPATCH ${e.mission.id}: ${e.explanation.headline}`);
}

// ---------------------------------------------------------------- emergency
hr('3. EMERGENCY: flooding cuts off Pai + mass-casualty blood need');
engine.triggerFlood({ hospitalId: 'pai_hospital', cause: 'Flash flooding cuts the Pai valley road (Route 1095)' });
engine.triggerEmergency({
  hospitalId: 'pai_hospital',
  item: 'blood_o_neg',
  units: 6,
  severity: 5,
  note: 'Mass-casualty incident at Pai Hospital; 6 units O- blood required immediately',
});
const pai = engine.state.hospitals.find((h) => h.id === 'pai_hospital')!;
const hubMhs = engine.state.hubs.find((h) => h.id === 'hub_maehongson')!;
const roadIfOpen = roadMinutes(hubMhs.coordinates, pai.coordinates, true);
const road = roadMinutes(hubMhs.coordinates, pai.coordinates, false);
say(`  ${clock(engine.state.timeMin)} Pai road access: ${pai.roadAccess ? 'open' : 'CUT OFF'} (road ETA now: ${road === null ? 'UNAVAILABLE' : fmtMin(road)}; had the road stayed open: ${roadIfOpen !== null ? fmtMin(roadIfOpen) : 'n/a'})`);
say(`  Direct line Mae Hong Son -> Pai: ${haversineKm(hubMhs.coordinates, pai.coordinates).toFixed(0)} km`);
engine.tick(1); // let the engine dispatch
const em = events.filter((e) => e.type === 'mission_dispatched').at(-1);
if (em && em.type === 'mission_dispatched') {
  say(`  ${clock(em.atMin)} DISPATCH ${em.mission.id}: ${em.explanation.headline}`);
  for (const b of em.explanation.bullets) say(`       - ${b}`);
}

// ------------------------------------------------- weather disruption mid-flight
hr('4. WEATHER DISRUPTION mid-flight — storm cell activates over the Pai corridor');
engine.runFor(8);
engine.activateStorm('storm_pai_corridor');
say(`  ${clock(engine.state.timeMin)} Storm 'Pai corridor storm cell' ACTIVE (radius 14 km, wind 55 km/h)`);
engine.runFor(2);
const reroute = events.find((e) => e.type === 'reroute');
if (reroute && reroute.type === 'reroute') {
  say(`  ${clock(reroute.atMin)} REROUTE ${reroute.missionId}: ${reroute.explanation.headline}`);
  for (const b of reroute.explanation.bullets) say(`       - ${b}`);
}

// ---------------------------------------------------------------- delivery
hr('5. FLY OUT THE EMERGENCY MISSION');
const emMission = em && em.type === 'mission_dispatched' ? em.mission : undefined;
let guard = 0;
while (emMission && emMission.status !== 'delivered' && guard < 400) {
  engine.tick(1);
  guard++;
}
const delivered = events.find((e) => e.type === 'delivered' && emMission && e.mission.id === emMission.id);
if (delivered && delivered.type === 'delivered') {
  const m = delivered.mission;
  const drone = engine.state.drones.find((d) => d.id === m.droneId)!;
  say(`  ${clock(delivered.atMin)} DELIVERED ${m.id} to ${engine.state.hospitals.find((h) => h.id === m.hospitalId)?.name}`);
  for (const b of delivered.explanation.bullets) say(`       - ${b}`);
  say(`  Drone ${drone.name} battery after delivery leg: ${drone.battery.toFixed(0)}% (reserve floor 20%)`);
  say(`  ${delivered.roadMinutes === null ? 'Road route was cut off by flooding — the drone was the only viable option.' : `Road would have taken ${fmtMin(delivered.roadMinutes)}; time saved ${delivered.timeSavedMin !== null ? fmtMin(delivered.timeSavedMin) : 'n/a'}.`}`);
}
engine.runFor(90);

// ---------------------------------------------------------------- summary
hr('6. NETWORK STATE AFTER SCENARIO');
say(`  Sim time: ${fmtMin(engine.state.timeMin)} | missions dispatched: ${engine.state.stats.missionsDispatched} (predictive: ${engine.state.stats.predictiveDispatches})`);
say(`  Deliveries completed: ${engine.state.stats.deliveriesCompleted} | total time saved vs road: ${fmtMin(engine.state.stats.totalTimeSavedMin)}`);
for (const d of engine.state.drones) {
  say(`  ${d.name}: ${d.status}, battery ${d.battery.toFixed(0)}%, at ${d.coordinates.map((x) => x.toFixed(3)).join(', ')}`);
}
say('  Pai O- blood after delivery: ' + engine.state.hospitals.find((h) => h.id === 'pai_hospital')!.inventory.blood_o_neg.units.toFixed(1) + ' units');

hr('EVENT TIMELINE');
for (const e of events) {
  const t = clock(e.atMin);
  switch (e.type) {
    case 'emergency_declared': say(`  ${t} [EMERGENCY] ${CATALOG[e.item].label} x${e.units} at ${e.hospitalId} (sev ${e.severity}) — ${e.note}`); break;
    case 'road_closed': say(`  ${t} [ROAD CLOSED] ${e.hospitalId}: ${e.cause}`); break;
    case 'storm_activated': say(`  ${t} [STORM] ${e.stormId} active`); break;
    case 'shortage_predicted': say(`  ${t} [PREDICTION] ${CATALOG[e.item].label} at ${e.hospitalId} stockout in ${e.hoursLeft.toFixed(1)}h`); break;
    case 'mission_dispatched': say(`  ${t} [DISPATCH] ${e.mission.id} ${e.mission.droneId} -> ${e.mission.hospitalId} (${e.mission.kind}, priority ${e.mission.priority}, ${e.mission.routeDistanceKm.toFixed(0)} km)`); break;
    case 'reroute': say(`  ${t} [REROUTE] ${e.missionId} around ${e.stormId}`); break;
    case 'mission_diverted': say(`  ${t} [DIVERT] ${e.abortedMissionId} preempted: ${e.reason}`); break;
    case 'mission_aborted': say(`  ${t} [ABORT] ${e.missionId}: ${e.reason}`); break;
    case 'delivered': say(`  ${t} [DELIVERED] ${e.mission.id} at ${e.mission.hospitalId}${e.timeSavedMin !== null ? `, saved ${fmtMin(e.timeSavedMin)} vs road` : ', road unavailable'}`); break;
    case 'drone_returned': say(`  ${t} [HOME] ${e.droneId}`); break;
  }
}

say('\nFacility geography is real (OSM-verified, Mae Hong Son, Thailand); aircraft, inventories, weather and timings are SIMULATED. Real deployment would require validated flight planning and aviation approvals.');
