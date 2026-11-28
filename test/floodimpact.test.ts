// Flood/road impact classification tests — the three-level distinction:
// exposure vs potentially-affected road vs confirmed closure.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { LngLat } from '../src/shared/types.ts';
import { classifyRoute, facilityFloodExposed, decodePolyline } from '../server/services/roadImpact.ts';
import { extractRoadClosures, type FloodArea } from '../server/services/floodAreas.ts';

// Flood polygon covering Pai town area
const PAI_FLOOD: FloodArea = {
  label: 'GISTDA flood area — Pai',
  polygon: [[[98.40, 19.34], [98.48, 19.34], [98.48, 19.39], [98.40, 19.39], [98.40, 19.34]]],
};
// Road from Mae Hong Son town to Pai that passes through the flood polygon
const ROAD_THROUGH_FLOOD: LngLat[] = [[97.9667, 19.3015], [98.20, 19.33], [98.4377, 19.3615]];
// Road that stays fully outside the polygon (ends at the polygon's NW edge)
const ROAD_BYPASS: LngLat[] = [[97.9667, 19.3015], [98.20, 19.55], [98.39, 19.35]];
// Authoritative closure area on the road segment
const CLOSURE_ON_ROAD: FloodArea = {
  label: 'official closure: Route 1095 km 42 (DRR)',
  polygon: [[[98.19, 19.32], [98.21, 19.32], [98.21, 19.34], [98.19, 19.34], [98.19, 19.32]]],
};

const PAI_POINT: LngLat = [98.4377, 19.3615];
const KHUN_YUAM_POINT: LngLat = [97.9363, 18.8306]; // outside the polygon

test('case 1: hospital inside flood polygon but road unaffected -> exposed, not closed', () => {
  // facility point is inside the flood polygon -> exposed
  assert.equal(facilityFloodExposed(PAI_POINT, [PAI_FLOOD]), true);
  // a road that stays outside the polygon is clear
  const impact = classifyRoute(ROAD_BYPASS, [PAI_FLOOD], []);
  assert.equal(impact.status, 'clear');
  // exposure alone never flips roadAccess — only confirmed closures do
  // (worldBuilder sets roadAccess=false only when a closure area is confirmed)
});

test('case 2: road geometry intersects flood polygon -> potentially-affected, NOT closed', () => {
  const impact = classifyRoute(ROAD_THROUGH_FLOOD, [PAI_FLOOD], []);
  assert.equal(impact.status, 'potentially-affected');
  assert.ok(impact.evidence.some((e) => e.includes('NOT a confirmed closure')));
  assert.ok(impact.evidence.some((e) => /km of road inside flood area/.test(e)));
});

test('case 3: hospital outside polygon but its road is affected', () => {
  assert.equal(facilityFloodExposed(KHUN_YUAM_POINT, [PAI_FLOOD]), false);
  const impact = classifyRoute(ROAD_THROUGH_FLOOD, [PAI_FLOOD], []);
  assert.equal(impact.status, 'potentially-affected');
});

test('case 4: authoritative closure evidence -> confirmed-closed', () => {
  const impact = classifyRoute(ROAD_THROUGH_FLOOD, [PAI_FLOOD], [CLOSURE_ON_ROAD]);
  assert.equal(impact.status, 'confirmed-closed');
  assert.ok(impact.evidence.some((e) => e.includes('official closure')));
  // extractRoadClosures only picks up explicitly flagged features
  const features = [
    { properties: { event: 'flood' }, geometry: { type: 'Polygon', coordinates: PAI_FLOOD.polygon } },
    { properties: { name: 'Route 1095 closed', status: 'closed' }, geometry: { type: 'Polygon', coordinates: CLOSURE_ON_ROAD.polygon } },
  ];
  const closures = extractRoadClosures(features);
  assert.equal(closures.length, 1, 'plain flood polygon must NOT count as a closure');
  assert.ok(closures[0].label.includes('Route 1095'));
});

test('case 5: missing/unavailable flood data -> clear, no crash, evidence preserved', () => {
  const impact = classifyRoute(ROAD_THROUGH_FLOOD, [], [], { source: 'GISTDA (unavailable)', retrievedAt: '2025-11-28' });
  assert.equal(impact.status, 'clear');
  assert.equal(facilityFloodExposed(PAI_POINT, []), false);
  assert.ok(impact.evidence.some((e) => e.includes('GISTDA (unavailable)')));
  const noGeom = classifyRoute(null, [PAI_FLOOD], []);
  assert.equal(noGeom.status, 'unknown');
});

test('decodePolyline: OSRM geometry decoding round-trips coordinates', () => {
  // encode a tiny path manually: (19.3015, 97.9667) -> (19.3615, 98.4377)
  const pts: [number, number][] = [[19.3015, 97.9667], [19.3615, 98.4377]];
  let prevLat = 0;
  let prevLng = 0;
  let enc = '';
  const encodeNum = (n: number) => {
    let v = n << 1;
    if (n < 0) v = ~v;
    let s = '';
    while (v >= 0x20) {
      s += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    return s + String.fromCharCode(v + 63);
  };
  for (const [lat, lng] of pts) {
    const la = Math.round(lat * 1e5);
    const lo = Math.round(lng * 1e5);
    enc += encodeNum(la - prevLat) + encodeNum(lo - prevLng);
    prevLat = la;
    prevLng = lo;
  }
  const dec = decodePolyline(enc);
  assert.ok(Math.abs(dec[0][0] - 97.9667) < 1e-4 && Math.abs(dec[0][1] - 19.3015) < 1e-4);
  assert.ok(Math.abs(dec[1][0] - 98.4377) < 1e-4 && Math.abs(dec[1][1] - 19.3615) < 1e-4);
});
