// Nationwide Thailand directory tests: real OSM snapshot, no facility cap,
// province correctness, pagination/filtering, region independence, scalability.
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

test('directory: bundled nationwide snapshot — thousands of hospitals, all coordinates in Thailand, no banned geography', async () => {
  await loadBundledDirectory();
  const s = computeStats();
  assert.ok(s.totalRecords >= 3000, `expected thousands of records, got ${s.totalRecords}`);
  assert.ok(s.hospitals >= 1400, `hospital count should meet/exceed the MOPH 2024 overnight-bed benchmark context (${s.hospitals})`);
  assert.ok(Object.keys(s.byProvince).length >= 60, `expected most Thai provinces covered, got ${Object.keys(s.byProvince).length}`);
  assert.ok(s.verifiedCoordinates === s.totalRecords, 'all bundled records should have Thailand-validated coordinates');
  assert.ok(s.benchmarkNote.includes('1,404'), 'benchmark note must reference the MOPH 2024 figure honestly');
  for (const f of queryDirectory({ page: 0, pageSize: 500 }).items) {
    assert.ok(!BANNED.test(f.name) && !BANNED.test(f.province), `banned geography in ${f.name}`);
    if (f.coordinates) {
      const [lng, lat] = f.coordinates;
      assert.ok(lng >= THAILAND.minLng && lng <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat, `outside Thailand: ${f.name}`);
    }
  }
});

test('directory: Tha Song Yang Hospital is in Tak Province, not Mae Hong Son', async () => {
  await loadBundledDirectory();
  const hit = queryDirectory({ bbox: [98.0, 17.0, 98.5, 17.5], page: 0, pageSize: 50 })
    .items.find((f) => /ท่าสองยาง|Tha Song Yang/i.test(f.name) || /ทースองยาง/i.test(f.nameTh ?? ''));
  assert.ok(hit, 'Tha Song Yang Hospital should be in the directory');
  assert.equal(hit.province, 'Tak');
});

test('api: directory endpoints — stats, pagination, filters, bbox, search; no cap of 8', async () => {
  const { base, close } = await boot();
  try {
    const stats = await getJson(base, '/api/directory/stats');
    assert.ok(stats.totalRecords >= 3000, 'no artificial cap — full national dataset served');
    assert.ok(Object.keys(stats.byProvince).length >= 60);

    const p0 = await getJson(base, '/api/directory/facilities?page=0&pageSize=50');
    assert.equal(p0.items.length, 50);
    assert.equal(p0.total, stats.totalRecords);
    const p1 = await getJson(base, '/api/directory/facilities?page=1&pageSize=50');
    assert.equal(p1.items.length, 50);
    assert.notEqual(p0.items[0].id, p1.items[0].id, 'pagination advances');

    const bkk = await getJson(base, '/api/directory/facilities?province=Bangkok&pageSize=10');
    assert.ok(bkk.total > 100, 'Bangkok has many hospitals');
    assert.ok(bkk.items.every((f: { province: string }) => f.province === 'Bangkok'));

    const hosp = await getJson(base, '/api/directory/facilities?category=hospital&pageSize=500');
    assert.ok(hosp.items.every((f: { category: string }) => f.category === 'hospital'));
    assert.equal(hosp.total, stats.hospitals);

    const bbox = await getJson(base, '/api/directory/facilities?bbox=98.0,17.0,98.5,17.5&pageSize=50');
    assert.ok(bbox.total > 0 && bbox.items.every((f: { coordinates: number[] }) => {
      const [lng, lat] = f.coordinates;
      return lng >= 98.0 && lng <= 98.5 && lat >= 17.0 && lat <= 17.5;
    }), 'bbox filter constrains results');

    const search = await getJson(base, '/api/directory/facilities?q=' + encodeURIComponent('ท่าสองยาง'));
    assert.ok(search.total >= 1 && search.items.some((f: { province: string }) => f.province === 'Tak'));

    const provinces = await getJson(base, '/api/directory/provinces');
    assert.ok(Object.keys(provinces.byProvince).length >= 60);
  } finally {
    await close();
  }
});

test('api: nationwide directory is independent of the selected simulation region; region switch works; scenario runs there', async () => {
  const { base, close } = await boot();
  try {
    const statsBefore = await getJson(base, '/api/directory/stats');
    const regions = await getJson(base, '/api/regions');
    assert.ok(regions.regions.includes('Tak') && regions.regions.includes('Mae Hong Son') && regions.regions.length === 77);

    const sw = await postJson(base, '/api/config/region', { region: 'Tak' });
    assert.equal(sw.region, 'Tak');
    assert.ok(sw.state.hospitals.length > 0, 'region world built from real facilities');
    assert.ok(sw.state.hospitals.every((h: { province: string }) => h.province === 'Tak' || h.province === undefined));

    // directory unchanged by region switch
    const statsAfter = await getJson(base, '/api/directory/stats');
    assert.equal(statsAfter.totalRecords, statsBefore.totalRecords);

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
    assert.ok(dash.directory.totalRecords >= 3000, 'national directory in dashboard');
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

test('scale: 3,030 records served from memory with zero routing requests (OSRM disabled)', async () => {
  const { base, close } = await boot();
  try {
    const t0 = Date.now();
    for (let page = 0; page < 7; page++) {
      const r = await getJson(base, `/api/directory/facilities?page=${page}&pageSize=500`);
      assert.equal(r.items.length, page === 6 ? 30 : 500);
    }
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 5000, `paginating 3,030 in-memory records took ${elapsed}ms — no per-facility external calls`);
    const stats = await getJson(base, '/api/directory/stats');
    assert.equal(stats.totalRecords, 3030);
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
