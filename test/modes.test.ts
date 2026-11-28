// Operating-mode tests: demo vs real-world, Thailand-only geography, provenance.
process.env.FETCH_TIMEOUT_MS = '2500';
process.env.OSRM_DISABLED = '1'; // keep external fetch attempts fast in tests
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index.ts';

const BANNED = /khaplu|skardu|shigar|hushe|dassu|gilgit|karakoram|pakistan|kashmir|ladakh/i;
const THAILAND = { minLng: 97, maxLng: 106, minLat: 5, maxLat: 21 };
const inThailand = ([lng, lat]: [number, number]) =>
  lng >= THAILAND.minLng && lng <= THAILAND.maxLng && lat >= THAILAND.minLat && lat <= THAILAND.maxLat;

async function boot() {
  const { app } = createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const get = async (base: string, p: string) => {
  const r = await fetch(base + p);
  assert.ok(r.ok, `${p} -> ${r.status}`);
  return r.json();
};
const post = async (base: string, p: string, body?: unknown) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test('modes: default is demo mode, Thailand-only geography, no banned locations', async () => {
  const { base, close } = await boot();
  try {
    const cfg = await get(base, '/api/config/mode');
    assert.equal(cfg.mode, 'demo');
    assert.equal(cfg.country, 'Thailand');

    const state = await get(base, '/api/state');
    assert.equal(state.mode, 'demo');
    assert.ok(state.hospitals.length >= 5);
    for (const h of state.hospitals) assert.ok(inThailand(h.coordinates), `facility outside Thailand: ${h.name} ${h.coordinates}`);
    for (const hub of state.hubs) assert.ok(inThailand(hub.coordinates), `hub outside Thailand: ${hub.name}`);
    assert.ok(!BANNED.test(JSON.stringify(state)), 'banned non-Thailand reference found in state');
    // provenance present
    assert.ok(state.dataSources.some((d: { isSimulated: boolean }) => d.isSimulated));
    assert.ok(state.hospitals.every((h: { provenance?: { isSimulated: boolean } }) => h.provenance && !h.provenance.isSimulated));
  } finally {
    await close();
  }
});

test('modes: real-world mode returns provenance statuses and stays in Thailand; invalid mode rejected', async () => {
  const { base, close } = await boot();
  try {
    const bad = await post(base, '/api/config/mode', { mode: 'pakistan' });
    assert.equal(bad.status, 400);

    const rw = await post(base, '/api/config/mode', { mode: 'real-world' });
    assert.equal(rw.status, 200);
    assert.equal(rw.body.mode, 'real-world');
    // fast path responds immediately; real-world sources arrive via async enrichment — poll for them
    let sources: any[] = rw.body.dataSources;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const st = await get(base, '/api/state');
      sources = st.dataSources;
      if (sources.length >= 4 && sources.some((d: any) => d.source.includes('OpenStreetMap'))) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert.ok(Array.isArray(sources) && sources.length >= 4);
    for (const d of sources) {
      assert.ok(['live', 'cached', 'stale', 'simulated', 'unavailable'].includes(d.status), `bad status ${d.status}`);
      assert.equal(typeof d.isSimulated, 'boolean');
    }
    // OSM source attempted (live/cached/unavailable — never silently demo data)
    assert.ok(sources.some((d: { source: string }) => d.source.includes('OpenStreetMap')));
    // simulated layers explicitly labelled
    assert.ok(sources.some((d: { isSimulated: boolean; status: string }) => d.isSimulated && d.status === 'simulated'));

    const state = await get(base, '/api/state');
    assert.equal(state.mode, 'real-world');
    for (const h of state.hospitals) assert.ok(inThailand(h.coordinates), `facility outside Thailand: ${h.name}`);
    assert.ok(!BANNED.test(JSON.stringify(state)), 'banned reference in real-world state');

    const refresh = await post(base, '/api/data/refresh');
    assert.equal(refresh.status, 200);
    assert.equal(refresh.body.mode, 'real-world');

    // switch back to demo and run the scenario there
    const demo = await post(base, '/api/config/mode', { mode: 'demo' });
    assert.equal(demo.body.mode, 'demo');
    await post(base, '/api/simulation/speed', { speed: 0 });
    await post(base, '/api/scenarios/flood-blood');
    const s2 = await get(base, '/api/state');
    const m = s2.missions.find((m: { kind: string }) => m.kind === 'emergency');
    assert.ok(m, 'emergency mission dispatched in demo mode after switching back');
    const target = s2.hospitals.find((h: { id: string }) => h.id === m.hospitalId);
    assert.ok(target, 'mission targets a real facility in the region');
    assert.equal(target.roadAccess, false);
  } finally {
    await close();
  }
});
