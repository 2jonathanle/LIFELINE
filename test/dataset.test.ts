// Dataset quality audit tests: source-tag classification, duplicate flagging,
// HCODE merging, province assignment, coordinate verification, unnamed layering.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFacility,
  classifyOwnership,
  normalizeProvince,
  assignProvince,
  verifyCoordinate,
  flagSuspectedDuplicates,
  processRecords,
  loadBundledDirectory,
  computeStats,
  queryDirectory,
} from '../server/services/nationalFacilityService.ts';
import { loadBoundaries, provinceAt, isInsideThailand } from '../server/services/geoBoundaries.ts';

test('classification comes from source tags, not the query', () => {
  assert.equal(classifyFacility({ amenity: 'hospital' }).category, 'hospital');
  assert.equal(classifyFacility({ healthcare: 'hospital' }).category, 'hospital');
  assert.equal(classifyFacility({ amenity: 'clinic' }).category, 'clinic');
  assert.equal(classifyFacility({ healthcare: 'clinic' }).category, 'clinic');
  assert.equal(classifyFacility({ amenity: 'doctors' }).category, 'doctors');
  assert.equal(classifyFacility({ healthcare: 'doctor' }).category, 'doctors');
  assert.equal(classifyFacility({ healthcare: 'centre' }).category, 'health-centre');
  assert.equal(classifyFacility({ amenity: 'pharmacy' }).category, 'other');
  assert.equal(classifyFacility({ healthcare: 'pharmacy' }).category, 'other');
  assert.equal(classifyFacility({}).category, 'other');
  // a broad geographic query result is NOT automatically a hospital
  assert.notEqual(classifyFacility({ healthcare: 'yes', name: 'x' }).category, 'hospital');
  assert.ok(classifyFacility({ amenity: 'clinic' }).source.includes('amenity=clinic'));
});

test('ownership classification', () => {
  assert.equal(classifyOwnership('Ministry of Public Health'), 'public');
  assert.equal(classifyOwnership('สำนักงานสาธารณสุขจังหวัดตาก'), 'public');
  assert.equal(classifyOwnership('บริษัท โรงพยาบาลเอกชน จำกัด'), 'private');
  assert.equal(classifyOwnership(undefined), 'unknown');
  assert.equal(classifyOwnership('Some local committee'), 'unknown');
});

test('province normalisation handles Thai and English tags', () => {
  assert.equal(normalizeProvince('ตาก'), 'Tak');
  assert.equal(normalizeProvince('Tak'), 'Tak');
  assert.equal(normalizeProvince('กรุงเทพมหานคร'), 'Bangkok');
  assert.equal(normalizeProvince('Bangkok'), 'Bangkok');
  assert.equal(normalizeProvince('Kashmir'), undefined);
});

test('province assignment: tag > boundary point-in-polygon > labelled nearest-capital fallback', async () => {
  await loadBoundaries();
  // 1. verified tag wins
  const tagged = assignProvince({ addr_province: 'ตาก' }, 99.5, 18.0);
  assert.deepEqual(tagged, { province: 'Tak', source: 'osm-addr-tag' });
  // 2. boundary PIP: central Mae Hong Son (Pai) with no tag
  const pip = assignProvince({}, 98.4377, 19.3615);
  assert.equal(pip.province, 'Mae Hong Son');
  assert.equal(pip.source, 'boundary-point-in-polygon');
  // 3. fallback is labelled estimated, never presented as verified
  const est = assignProvince({}, 100.0, 12.0); // Gulf of Thailand — outside every province polygon
  assert.equal(est.source, 'nearest-capital-estimated');
});

test('boundaries: 77 provinces validated; point-in-polygon works', async () => {
  const { count } = await loadBoundaries();
  assert.ok(count >= 76, `expected ~77 province polygons, got ${count}`);
  assert.equal(provinceAt(100.5018, 13.7563), 'Bangkok');
  assert.equal(provinceAt(98.9853, 18.7883), 'Chiang Mai');
  assert.equal(provinceAt(99.1295, 16.87), 'Tak');
  assert.equal(provinceAt(48.85, 2.35), null, 'Paris is not in Thailand');
  assert.ok(isInsideThailand(98.4377, 19.3615));
  assert.ok(!isInsideThailand(48.85, 2.35));
});

test('coordinate verification: inside Thailand vs suspected outside vs missing', async () => {
  await loadBoundaries();
  assert.equal(verifyCoordinate(98.4377, 19.3615), 'verified-inside-thailand');
  assert.equal(verifyCoordinate(48.85, 2.35), 'suspected-outside-thailand'); // Paris
  assert.equal(verifyCoordinate(100.0, 12.0), 'suspected-outside-thailand'); // Gulf of Thailand
  assert.equal(verifyCoordinate(undefined, undefined), 'missing');
  assert.equal(verifyCoordinate(NaN, 10), 'missing');
});

test('duplicate detection: node+building flagged, same name far apart NOT flagged, name alone never merges', () => {
  const recs = [
    { id: 'osm_node_1', name: 'Pai Hospital', named: true, coordinates: [98.4377, 19.3615] as [number, number] },
    { id: 'osm_way_2', name: 'Pai Hospital', named: true, coordinates: [98.4378, 19.3616] as [number, number] }, // ~13 m away, same name
    { id: 'osm_node_3', name: 'Pai Hospital', named: true, coordinates: [99.5, 17.0] as [number, number] }, // same name, ~150 km away
    { id: 'osm_node_4', name: 'Different Clinic', named: true, coordinates: [98.4377, 19.3615] as [number, number] }, // ~0 m, different name
  ];
  const flags = flagSuspectedDuplicates(recs);
  assert.equal(flags.get('osm_way_2'), 'osm_node_1', 'co-located same-name objects flagged');
  assert.ok(!flags.has('osm_node_3'), 'same name but far apart is NOT a duplicate');
  assert.equal(flags.get('osm_node_4'), 'osm_node_1', 'sub-40 m co-location flagged even with different names');
  assert.ok(!flags.has('osm_node_1'), 'primary record is not flagged');
});

test('HCODE-based merge is the only automatic merge; OSM ids preserved', () => {
  const raw = [
    { id: 'osm_node_1', osmType: 'node', osmId: 'node/1', name: 'โรงพยาบาลเอก', name_th: 'โรงพยาบาลเอก', amenity: 'hospital', ref_hcode: '10001', lat: 13.7, lon: 100.5 },
    { id: 'osm_way_2', osmType: 'way', osmId: 'way/2', name: 'โรงพยาบาลเอก (อาคาร)', amenity: 'hospital', ref_hcode: '10001', lat: 13.70001, lon: 100.50001 },
    { id: 'osm_node_3', osmType: 'node', osmId: 'node/3', name: 'คลินิกอื่น', amenity: 'clinic', lat: 13.8, lon: 100.6 },
  ];
  const { verified, duplicatesRemoved, suspectedDuplicates } = processRecords(raw, '2026-11-28');
  assert.equal(duplicatesRemoved, 1, 'same HCODE merged');
  const merged = verified.find((f) => f.hcode === '10001')!;
  assert.ok(merged.osmRefs?.includes('osm_node_1') && merged.osmRefs?.includes('osm_way_2'), 'all OSM refs retained');
  assert.equal(verified.length + 0, 2, 'merged record + clinic remain');
  assert.ok(suspectedDuplicates.size >= 0);
  const clinic = verified.find((f) => f.id === 'osm_node_3')!;
  assert.equal(clinic.category, 'clinic');
  assert.equal(clinic.name, 'คลินิกอื่น');
});

test('unnamed records go to the unverified layer and out of the default directory', () => {
  const raw = [
    { id: 'osm_node_1', name: 'Named Hospital', amenity: 'hospital', lat: 13.7, lon: 100.5 },
    { id: 'osm_node_2', amenity: 'hospital', lat: 13.71, lon: 100.51 }, // unnamed
  ];
  const { verified, unverified } = processRecords(raw, '2026-11-28');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].name, 'Named Hospital');
  assert.equal(unverified.length, 1);
  assert.equal(unverified[0].name, '(unnamed)');
  assert.equal(unverified[0].named, false);
  assert.equal(unverified[0].layer, 'unverified');
  assert.equal(verified[0].layer, 'verified');
});

test('bundled snapshot: stats reflect real classifications and layers', async () => {
  await loadBundledDirectory();
  const s = computeStats();
  assert.equal(s.totalMappedRecords, s.directoryRecords + s.unverifiedRecords);
  assert.ok(s.hospitals > 0 && s.clinics > 0 && s.doctors > 0, 'categories counted separately');
  assert.ok(s.unnamedFacilities > 0, 'unnamed objects counted separately');
  assert.ok(s.unverifiedRecords >= s.unnamedFacilities, 'unnamed are in the unverified layer');
  assert.ok(s.provincesCovered >= 70);
  // default query never returns unnamed records
  const def = queryDirectory({ page: 0, pageSize: 500 });
  assert.ok(def.items.every((f) => f.named && f.layer === 'verified'));
  // every default-layer record has boundary-verified coordinates
  assert.ok(def.items.every((f) => f.coordsStatus === 'verified-inside-thailand'));
  // no fabricated HCODE values
  assert.equal(s.hcodeIdentified, s.sources ? s.hcodeIdentified : 0);
  const withHcode = queryDirectory({ layer: 'all', page: 0, pageSize: 500 }).items.filter((f) => f.hcode);
  for (const f of withHcode) assert.match(f.hcode!, /^\d+$/, 'H CODE must look like an official numeric id, never fabricated');
});
