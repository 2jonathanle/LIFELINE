// Real-world wiring tests: flood polygons cut road access, TMD-style warnings
// hold missions, OSRM road table drives "time saved vs road".
process.env.FETCH_TIMEOUT_MS = '2500';
process.env.OSRM_DISABLED = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { LogisticsEngine } from '../src/engine/index.ts';
import { pointInPolygon, pointInRing } from '../src/engine/geo.ts';
import { extractFloodAreas, pointInFloodArea } from '../server/services/floodAreas.ts';
import { buildRegionWorld } from '../server/services/regionService.ts';
import { loadBundledDirectory } from '../server/services/nationalFacilityService.ts';
import type { EngineEvent } from '../src/shared/types.ts';

test('geo: point-in-polygon (flood areas)', () => {
  const ring: [number, number][] = [[98.0, 19.0], [99.0, 19.0], [99.0, 20.0], [98.0, 20.0], [98.0, 19.0]];
  assert.ok(pointInRing([98.5, 19.5], ring));
  assert.ok(!pointInRing([97.5, 19.5], ring));
  assert.ok(pointInPolygon([98.5, 19.5], [ring]));
  assert.ok(!pointInPolygon([97.5, 19.5], [ring]));
});

test('gistda: extractFloodAreas parses GeoJSON polygons and points', () => {
  const features = [
    { type: 'Feature', properties: { event: 'flood' }, geometry: { type: 'Polygon', coordinates: [[[98.0, 19.0], [99.0, 19.0], [99.0, 20.0], [98.0, 19.0]]] } },
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [98.4, 19.36] } },
  ];
  const areas = extractFloodAreas(features);
  assert.equal(areas.length, 2);
  assert.ok(pointInFloodArea([98.5, 19.5], areas[0]));
  assert.ok(!pointInFloodArea([97.5, 19.5], areas[0]));
  assert.ok(pointInFloodArea([98.4377, 19.3615], areas[1])); // Pai Hospital near the point
});

test('region world builder (live path): flood polygon flags exposure but not closure, road source labelled', async () => {
  await loadBundledDirectory();
  const floodAreas = [{ label: 'flood', polygon: [[[98.0, 19.0], [99.0, 19.0], [99.0, 20.0], [98.0, 19.0]]] as [number, number][][] }] as never;
  const world = await buildRegionWorld('Mae Hong Son', 'real-world', {
    floodAreas,
    warnings: [{ source: 'TMD warning', province: 'Mae Hong Son', severity: 'high', text: 'severe storm', isSimulated: false }],
    deferRoads: true,
    dataSources: [{ source: 'OpenStreetMap via Overpass API — test', status: 'live', isSimulated: false }],
  });
  assert.equal(world.mode, 'real-world');
  const exposed = world.hospitals.filter((h) => h.floodExposed);
  assert.ok(exposed.length >= 1, 'facilities inside the flood polygon are flagged exposed');
  for (const h of exposed) {
    assert.equal(h.roadAccess, true, 'flood exposure is NOT a confirmed closure — road access preserved');
    assert.ok(h.roadStatusByHub && Object.keys(h.roadStatusByHub).length >= 1, 'per-hub road impact classified');
    assert.equal(h.roadEstimateSource, 'haversine-estimate', 'deferred roads stay labelled as estimates');
  }
  assert.equal(world.weather.warnings.length, 1);
});

test('engine: high weather warning over the province holds the mission, then releases', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  e.state.weather.warnings = [
    { source: 'TMD warning', province: 'Mae Hong Son', severity: 'high', text: 'severe storm warning', isSimulated: false },
  ];
  e.triggerEmergency({ hospitalId: 'pai_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'MCI' });
  e.runFor(5);
  assert.equal(e.state.missions.length, 0, 'no mission dispatched while warning active');
  assert.ok(events.some((x) => x.type === 'mission_held'), 'mission_held event emitted');
  // warning clears -> dispatch proceeds
  e.state.weather.warnings = [];
  e.runFor(2);
  assert.ok(e.state.missions.some((m) => m.status === 'active' && m.kind === 'emergency'), 'emergency mission dispatched after warning clears');
});

test('engine: delivery time-saved uses real OSRM road minutes when present', () => {
  const e = new LogisticsEngine();
  const events: EngineEvent[] = [];
  e.subscribe((ev) => events.push(ev));
  const pai = e.state.hospitals.find((h) => h.id === 'pai_hospital')!;
  pai.roadMinutesByHub = { hub_maehongson: 117 }; // real OSRM: Mae Hong Son -> Pai ~117 min
  pai.roadEstimateSource = 'osrm-live';
  e.triggerEmergency({ hospitalId: 'pai_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'MCI' });
  let guard = 0;
  while (e.state.stats.deliveriesCompleted === 0 && guard < 400) {
    e.tick(1);
    guard++;
  }
  const d = events.find((x) => x.type === 'delivered');
  assert.ok(d && d.type === 'delivered');
  assert.equal(d.roadMinutes, 117, 'road minutes come from the OSRM table');
  assert.ok(d.timeSavedMin !== null && d.timeSavedMin > 60, `time saved vs real road time (${d.timeSavedMin?.toFixed(0)} min)`);
});
