// Nationwide Thailand directory tests: real OSM snapshot, no facility cap,
// province correctness, pagination/filtering, region independence, scalability,
// and the verified/unverified data-quality layers.
process.env.FETCH_TIMEOUT_MS = '2500';
process.env.OSRM_DISABLED = '1'; // no live routing calls in tests
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index.ts';
import {
  loadBundledDirectory,
  computeStats,
  queryDirectory,
} from '../server/services/nationalFacilityService.ts';

const BANNED = /khaplu|skardu|shigar|hushe|dassu|gilgit|karakoram|pakistan|kashmir|ladakh/i;
const THAILAND = { minLng: 97, maxLng: 106, minLat: 5, maxLat: 21 };

async function boot() {
  const { app } = createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}
async function getJson(base: string, path: string) {
  const r = await fetch(base + path);
  assert.ok(r.ok, `${path} -> ${r.status}`);
  return r.json();
}
async function postJson(base: string, path: string, body?: unknown) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(r.ok, `${path} -> ${r.status}`);
  return r.json();
}

test('directory: bundled nationwide snapshot — labelled counts, all default-layer coordinates verified inside Thailand', async () => {
  await loadBundledDirectory();
  const s = computeStats();
  assert.ok(s.totalMappedRecords >= 5000, `expected thousands of mapped records, got ${s.totalMappedRecords}`);
  assert.equal(s.totalMappedRecords, s.directoryRecords + s.unverifiedRecords, 'layers partition the records');
  assert.ok(s.hospitals >= 1400, `mapped hospital count should be in the MOPH 2024 benchmark range context (${s.hospitals})`);
  assert.ok(s.clinics > 1000 && s.doctors > 300, 'clinics and doctors classified separately from hospitals');
  assert.ok(s.provincesCovered >= 70, `expected most Thai provinces covered, got ${s.provincesCovered}`);
  assert.equal(s.verifiedCoordinates + s.suspectedOutsideCoordinates + s.missingCoordinates, s.totalMappedRecords);
  assert.ok(s.coverageNote.includes('NOT an authoritative national hospital census'));
  assert.ok(s.benchmarkNote.includes('1,404'), 'benchmark note must reference the MOPH 2024 figure honestly');
  for (const f of queryDirectory({ page: 0, pageSize: 500 }).items) {
    assert.ok(!BANNED.test(f.name) && !BANNED.test(f.province), `banned geography in ${f.name}`);
    assert.equal(f.layer, 'verified');
    assert.ok(f.named, 'default directory contains named facilities only');
    if (f.coordinates) {
      const [lng, lat] = f.coordinates;
      assert.ok(lng >= THAILAND.minLng && lng <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat, `outside Thailand: ${f.name}`);
      assert.equal(f.coordsStatus, 'verified-inside-thailand');
    }
  }
});

test('directory: unnamed records are kept in the unverified layer, not presented as verified hospitals', async () => {
  await loadBundledDirectory();
  const s = computeStats();
  assert.ok(s.unnamedFacilities > 0, 'there are unnamed OSM objects');
  assert.equal(s.unverifiedRecords >= s.unnamedFacilities, true, 'unverified layer holds at least all unnamed records');
  const def = queryDirectory({ page: 0, pageSize: 500 });
  assert.ok(def.items.every((f) => f.named), 'default directory excludes unnamed records');
  const unv = queryDirectory({ layer: 'unverified', includeSuspectedDuplicates: true, page: 0, pageSize: 500 });
  assert.equal(unv.total, s.unverifiedRecords, 'unverified layer holds all unverified records');
  assert.ok(unv.items.some((f) => !f.named), 'unverified layer exposes unnamed objects for inspection');
  assert.ok(unv.items.every((f) => f.layer === 'unverified'));
  // headline hospital stats count the verified layer only
  assert.ok(s.hospitals < s.totalMappedRecords, 'hospital count is not the raw record count');
});

test('directory: Tha Song Yang Hospital is in Tak Province, not Mae Hong Son', async () => {
  await loadBundledDirectory();
  const hit = queryDirectory({ q: 'ท่าสองยาง', page: 0, pageSize: 10 })
    .items.find((f) => /ท่าสองยาง/.test(f.name));
  assert.ok(hit, 'Tha Song Yang Hospital should be in the directory');
  assert.equal(hit.province, 'Tak');
  assert.equal(hit.category, 'hospital');
});

test('api: directory endpoints — stats, pagination, filters, bbox, search, layers; no cap of 8', async () => {
  const { base, close } = await boot();
  try {
    const stats = await getJson(base, '/api/directory/stats');
    assert.ok(stats.directoryRecords >= 5000, 'no artificial cap — full national dataset served');
    assert.ok(stats.provincesCovered >= 70);
    assert.equal(stats.totalMappedRecords, stats.directoryRecords + stats.unverifiedRecords);

    const p0 = await getJson(base, '/api/directory/facilities?page=0&pageSize=50');
    assert.equal(p0.items.length, 50);
    // default view hides suspected duplicates; the full layer keeps them
    const full = await getJson(base, '/api/directory/facilities?includeSuspectedDuplicates=true&pageSize=1');
    assert.equal(full.total, stats.directoryRecords);
    assert.ok(p0.total <= stats.directoryRecords);
    const p1 = await getJson(base, '/api/directory/facilities?page=1&pageSize=50');
    assert.equal(p1.items.length, 50);
    assert.notEqual(p0.items[0].id, p1.items[0].id, 'pagination advances');

    const bkk = await getJson(base, '/api/directory/facilities?province=Bangkok&pageSize=10');
    assert.ok(bkk.total > 100, 'Bangkok has many facilities');
    assert.ok(bkk.items.every((f: { province: string }) => f.province === 'Bangkok'));

    const hosp = await getJson(base, '/api/directory/facilities?category=hospital&includeSuspectedDuplicates=true&pageSize=500');
    assert.ok(hosp.items.every((f: { category: string }) => f.category === 'hospital'));
    assert.equal(hosp.total, stats.hospitals);

    const clin = await getJson(base, '/api/directory/facilities?category=clinic&pageSize=10');
    assert.ok(clin.total > 0 && clin.items.every((f: { category: string }) => f.category === 'clinic'));

    const bbox = await getJson(base, '/api/directory/facilities?bbox=98.0,17.0,98.5,17.5&pageSize=50');
    assert.ok(bbox.total > 0 && bbox.items.every((f: { coordinates: number[] }) => {
      const [lng, lat] = f.coordinates;
      return lng >= 98.0 && lng <= 98.5 && lat >= 17.0 && lat <= 17.5;
    }), 'bbox filter constrains results');

    const search = await getJson(base, '/api/directory/facilities?q=' + encodeURIComponent('ท่าสองยาง'));
    assert.ok(search.total >= 1 && search.items.some((f: { province: string }) => f.province === 'Tak'));

    // optional data-quality layer: unnamed/unverified objects inspectable but separate
    const unv = await getJson(base, '/api/directory/facilities?layer=unverified&includeSuspectedDuplicates=true&pageSize=50');
    assert.equal(unv.total, stats.unverifiedRecords);
    assert.ok(unv.items.every((f: { layer: string }) => f.layer === 'unverified'));

    // suspected duplicates visible only on request
    const withDup = await getJson(base, '/api/directory/facilities?includeSuspectedDuplicates=true&pageSize=500');
    assert.equal(withDup.total, stats.directoryRecords, 'flagged duplicates retained in data');
    const dupSample = withDup.items.filter((f: { suspectedDuplicateOf?: string }) => f.suspectedDuplicateOf);
    assert.ok(stats.suspectedDuplicates === 0 || dupSample.length > 0, 'suspected duplicates are flagged, not silently merged');

    const provinces = await getJson(base, '/api/directory/provinces');
    assert.ok(Object.keys(provinces.byProvince).length >= 70);
  } finally {
    await close();
  }
});

test('api: nationwide directory is independent of the selected simulation region; region switch works; scenario runs there', async () => {
  const { base, close } = await boot();
  try {
    const statsBefore = await getJson(base, '/api/directory/stats');
    const regions = await getJson(base, '/api/regions');
    assert.ok(regions.regions.some((r: { name: string }) => r.name === 'Tak') && regions.regions.some((r: { name: string }) => r.name === 'Mae Hong Son') && regions.regions.length === 77);

    const sw = await postJson(base, '/api/config/region', { region: 'Tak' });
    assert.equal(sw.region, 'Tak');
    assert.ok(sw.state.hospitals.length > 0, 'region world built from real facilities');
    assert.ok(sw.state.hospitals.every((h: { province: string }) => h.province === 'Tak' || h.province === undefined));

    // directory unchanged by region switch
    const statsAfter = await getJson(base, '/api/directory/stats');
    assert.equal(statsAfter.directoryRecords, statsBefore.directoryRecords);

    // emergency scenario works in the new region
    await postJson(base, '/api/simulation/speed', { speed: 0 });
    const sc = await postJson(base, '/api/scenarios/flood-blood');
    const mission = sc.state.missions.find((m: { kind: string }) => m.kind === 'emergency');
    assert.ok(mission, 'emergency dispatched in Tak region');
    const target = sc.state.hospitals.find((h: { id: string }) => h.id === mission.hospitalId);
    assert.ok(target, 'mission targets a facility in Tak');
    assert.equal(target.roadAccess, false);

    // invalid region rejected
    const bad = await fetch(base + '/api/config/region', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ region: 'Kashmir' }),
    });
    assert.equal(bad.status, 400);

    // switch back
    const back = await postJson(base, '/api/config/region', { region: 'Mae Hong Son' });
    assert.equal(back.region, 'Mae Hong Son');
  } finally {
    await close();
  }
});

test('api: dashboard stats expose national directory separately from the small operational simulation', async () => {
  const { base, close } = await boot();
  try {
    const dash = await getJson(base, '/api/dashboard/stats');
    assert.ok(dash.directory.directoryRecords >= 5000, 'national directory in dashboard');
    assert.ok(dash.facilitiesInRegion <= 12 && dash.facilitiesInRegion > 0, 'simulation region is a small subset');
    assert.ok(dash.simulation && typeof dash.simulation.missionsDispatched === 'number');
    assert.ok(Array.isArray(dash.dataSources));
  } finally {
    await close();
  }
});

test('api: risk endpoint returns transparent assessments for a province', async () => {
  const { base, close } = await boot();
  try {
    const risk = await getJson(base, '/api/risk?province=Bangkok');
    assert.ok(risk.count > 0);
    const a = risk.assessments[0];
    assert.equal(typeof a.score, 'number');
    assert.ok(a.score >= 0 && a.score <= 100);
    assert.equal(typeof a.explanation, 'string');
  } finally {
    await close();
  }
});

test('scale: thousands of records served from memory with zero routing requests (OSRM disabled)', async () => {
  const { base, close } = await boot();
  try {
    const t0 = Date.now();
    let seen = 0;
    for (let page = 0; ; page++) {
      const r = await getJson(base, `/api/directory/facilities?includeSuspectedDuplicates=true&page=${page}&pageSize=500`);
      seen += r.items.length;
      if (r.items.length < 500) break;
      assert.ok(page < 50, 'terminates');
    }
    const stats = await getJson(base, '/api/directory/stats');
    assert.equal(seen, stats.directoryRecords);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 30000, `paginating the directory took ${elapsed}ms — per-record network calls would take minutes`);
  } finally {
    await close();
  }
});

test('demo mode stays offline: no live data sources claimed without credentials', async () => {
  const { base, close } = await boot();
  try {
    const state = await getJson(base, '/api/state');
    assert.equal(state.mode, 'demo');
    for (const ds of state.dataSources) {
      if (ds.isSimulated) assert.equal(ds.status, 'simulated');
      else assert.ok(ds.status === 'cached' || ds.status === 'simulated', `demo mode must not claim live data: ${ds.source} (${ds.status})`);
    }
  } finally {
    await close();
  }
});
