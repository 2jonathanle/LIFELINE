// Fix 1 acceptance: real-world feeds are scoped to the SELECTED province.
// These tests fail against the old hard-coded Mae Hong Son behavior.
import test from 'node:test';
import assert from 'node:assert/strict';
import { overpassQueryForProvince, nominatimQueryForProvince } from '../server/integrations/osm.ts';
import { mophHospitalUrl } from '../server/integrations/moph.ts';
import { provinceCenter } from '../server/integrations/tmd.ts';

test('feeds scope to the selected province, not hard-coded Mae Hong Son', () => {
  const q = overpassQueryForProvince('Krabi');
  assert.ok(q.includes('"name"="Krabi"'), 'Overpass area query uses the selected province boundary');
  assert.ok(!q.includes('Mae Hong Son'));
  assert.ok(nominatimQueryForProvince('Krabi').includes('Krabi'));
  const url = mophHospitalUrl('Chiang Mai');
  assert.ok(url.includes('province=Chiang%20Mai'), 'MOPH URL queries the selected province');
  assert.ok(!url.includes('Mae%20Hong%20Son'));
});

test('weather station anchor follows the selected province capital', () => {
  const [lng, lat] = provinceCenter('Bangkok');
  assert.ok(Math.abs(lng - 100.5018) < 0.01 && Math.abs(lat - 13.7563) < 0.01);
  const [mhsLng, mhsLat] = provinceCenter('Mae Hong Son');
  assert.ok(Math.abs(mhsLng - 97.9667) < 0.01 && Math.abs(mhsLat - 19.3015) < 0.01);
  assert.notDeepEqual(provinceCenter('Bangkok'), provinceCenter('Krabi'));
});
