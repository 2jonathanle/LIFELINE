// Real-world wiring tests: flood polygons cut road access, TMD-style warnings
// hold missions, OSRM road table drives "time saved vs road".
process.env.FETCH_TIMEOUT_MS = '2500';
process.env.OSRM_DISABLED = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { LogisticsEngine } from '../src/engine/index.ts';
import { pointInPolygon, pointInRing } from '../src/engine/geo.ts';
import { extractFloodAreas, pointInFloodArea } from '../server/services/floodAreas.ts';
import { buildRealWorldWorld } from '../server/worldBuilder.ts';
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

test('real-world world builder: flood area cuts roadAccess, warnings carried, road source labelled', async () => {
  const world = await buildRealWorldWorld({
    facilities: [
      { id: 'osm_1', name: 'Pai Hospital', coordinates: [98.4377, 19.3615], kind: 'hospital' },
      { id: 'osm_2', name: 'Khun Yuam Hospital', coordinates: [97.9363, 18.8306], kind: 'hospital' },
    ],
    weather: null,
    warnings: [{ source: 'TMD warning', province: 'Mae Hong Son', severity: 'high', text: 'severe storm', isSimulated: false }],
    floodAreas: [{ label: 'flood', polygon: [[[98.0, 19.0], [99.0, 19.0], [99.0, 20.0], [98.0, 19.0]]] }],
    closures: [],
    mophHospitals: [],
    dataSources: [{ source: 'OpenStreetMap via Overpass API — test', status: 'live', isSimulated: false }],
  });
  assert.equal(world.mode, 'real-world');
  const pai = world.hospitals.find((h) => h.name === 'Pai Hospital')!;
  // inside a flood polygon = EXPOSED, but roadAccess stays true without a confirmed closure
  assert.equal(pai.floodExposed, true, 'facility inside flood polygon is flagged exposed');
  assert.equal(pai.roadAccess, true, 'no confirmed closure -> road access preserved');
  assert.ok(pai.roadStatusByHub && Object.keys(pai.roadStatusByHub).length === 2, 'per-hub road impact classified');
  assert.equal(pai.province, 'Mae Hong Son');
  assert.equal(world.weather.warnings.length, 1);
  assert.ok(['osrm-live', 'haversine-estimate'].includes(pai.roadEstimateSource ?? ''));
  const osrm = world.dataSources.find((d) => d.source.includes('OSRM'));
  assert.ok(osrm, 'OSRM provenance entry present');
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
