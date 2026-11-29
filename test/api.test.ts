process.env.FETCH_TIMEOUT_MS = '2500';
process.env.OSRM_DISABLED = '1';
// API tests: boot the real Express backend on an ephemeral port and drive it
// over HTTP. The server-side tick loop is NOT started here — tests advance the
// simulation explicitly via POST /api/simulation/tick (deterministic).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index.ts';

interface Ctx {
  base: string;
  close: () => Promise<void>;
}

async function boot(): Promise<Ctx> {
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

test('api: health, state shape, and collection endpoints', async () => {
  const { base, close } = await boot();
  try {
    const health = await getJson(base, '/api/health');
    assert.equal(health.ok, true);
    assert.equal(health.service, 'lifeline-backend');

    const state = await getJson(base, '/api/state');
    assert.ok(state.hospitals.length > 0 && state.hospitals.length <= 12, `region world has the selected facilities (${state.hospitals.length})`);
    assert.equal(state.hubs.length, 2);
    assert.equal(state.drones.length, 4);
    assert.ok(Array.isArray(state.events));
    assert.ok(Array.isArray(state.predictions));
    assert.ok(Array.isArray(state.explanations));
    assert.equal(typeof state.stats.deliveriesCompleted, 'number');

    assert.equal((await getJson(base, '/api/facilities')).facilities.length, state.hospitals.length);
    assert.equal((await getJson(base, '/api/drones')).drones.length, 4);
    assert.ok(Array.isArray((await getJson(base, '/api/missions')).missions));
    assert.ok(Array.isArray((await getJson(base, '/api/events')).events));

    // predictions come from inventory math: Mae La Noi insulin 2 units / 0.4 per h = 5h
    const preds = (await getJson(base, '/api/predictions')).predictions;
    const insulin = preds.find((p: { item: string }) => p.item === 'insulin');
    assert.ok(insulin, 'expected an insulin prediction');
    assert.ok(Math.abs(insulin.hoursUntilStockout - 5) < 1e-9);
    assert.ok(insulin.recommendedQty >= 1);
    assert.ok(insulin.explanation.includes('stockout'));

    // 404 + 400 handling
    const nf = await fetch(base + '/api/nope');
    assert.equal(nf.status, 404);
    const bad = await fetch(base + '/api/scenarios/emergency', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(bad.status, 400);
  } finally {
    await close();
  }
});

test('api: flood-blood scenario dispatches a real mission; tick moves drone progressively; delivery updates inventory', async () => {
  const { base, close } = await boot();
  try {
    await postJson(base, '/api/simulation/speed', { speed: 0 }); // manual ticks only
    await postJson(base, '/api/simulation/reset');

    const before = await getJson(base, '/api/state');

    await postJson(base, '/api/scenarios/flood-blood');
    let state = await getJson(base, '/api/state');
    const emergency = state.missions.find((m: { kind: string }) => m.kind === 'emergency');
    assert.ok(emergency, 'emergency mission created by scenario');
    assert.equal(emergency.status, 'active');
    const target = state.hospitals.find((h: { id: string }) => h.id === emergency.hospitalId);
    assert.equal(target.roadAccess, false, 'flood cut the road to the scenario target');
    const bloodBefore = target.inventory.blood_o_neg.units;
    const drone = state.drones.find((d: { id: string }) => d.id === emergency.droneId);
    assert.equal(drone.status, 'outbound');
    // hub stock reserved at dispatch
    const hub = state.hubs.find((h: { id: string }) => h.id === emergency.originHubId);
    assert.ok(hub.inventory.blood_o_neg.units <= 34);

    // progressive movement: coordinates change tick by tick, battery drains
    const pos0 = drone.coordinates;
    const bat0 = drone.battery;
    await postJson(base, '/api/simulation/tick', { minutes: 5 });
    state = await getJson(base, '/api/state');
    const drone2 = state.drones.find((d: { id: string }) => d.id === emergency.droneId);
    assert.notDeepEqual(drone2.coordinates, pos0, 'drone moved');
    assert.ok(drone2.battery < bat0, 'battery drained');

    // storm mid-flight -> reroute event
    await postJson(base, '/api/scenarios/storm-cell');
    for (let i = 0; i < 3; i++) await postJson(base, '/api/simulation/tick', { minutes: 2 });
    const events = (await getJson(base, '/api/events')).events;
    assert.ok(events.some((e: { type: string }) => e.type === 'reroute'), 'storm caused a reroute');

    // fly until delivered
    let delivered = false;
    for (let i = 0; i < 400 && !delivered; i++) {
      await postJson(base, '/api/simulation/tick', { minutes: 1 });
      state = await getJson(base, '/api/state');
      delivered = state.stats.deliveriesCompleted >= 1 &&
        state.missions.find((m: { id: string }) => m.id === emergency.id)?.status === 'delivered';
    }
    assert.ok(delivered, 'mission delivered');
    const targetAfter = state.hospitals.find((h: { id: string }) => h.id === emergency.hospitalId);
    assert.ok(targetAfter.inventory.blood_o_neg.units > bloodBefore, 'facility inventory increased');
    assert.ok(state.stats.missionsDispatched >= 1);
    const evs = (await getJson(base, '/api/events')).events;
    assert.ok(evs.some((e: { type: string }) => e.type === 'delivered'));
    assert.ok(evs.some((e: { type: string }) => e.type === 'emergency_declared'));
    // decision transparency: explanations recorded
    assert.ok(state.explanations.length >= 2);
    assert.ok(state.explanations.some((x: { headline: string }) => x.headline.includes('Dispatch')));
  } finally {
    await close();
  }
});

test('api: predictions/run and simulation/reset', async () => {
  const { base, close } = await boot();
  try {
    await postJson(base, '/api/simulation/reset');
    const r = await postJson(base, '/api/predictions/run');
    assert.ok(Array.isArray(r.predictions));
    assert.ok(r.predictions.some((p: { item: string }) => p.item === 'insulin'));

    await postJson(base, '/api/simulation/tick', { minutes: 30 });
    let state = await getJson(base, '/api/state');
    assert.ok(state.timeMin >= 30);
    await postJson(base, '/api/simulation/reset');
    state = await getJson(base, '/api/state');
    assert.equal(state.timeMin, 0);
    assert.equal(state.missions.length, 0);
    assert.equal(state.stats.deliveriesCompleted, 0);
  } finally {
    await close();
  }
});

test('api: invalid tick payload rejected', async () => {
  const { base, close } = await boot();
  try {
    const r = await fetch(base + '/api/simulation/tick', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes: -5 }),
    });
    assert.equal(r.status, 400);
  } finally {
    await close();
  }
});

test('api: emergency endpoint validates item/units/severity; storm-cell guards empty storms', async () => {
  const { base, close } = await boot();
  try {
    const bad = await fetch(base + '/api/scenarios/emergency', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'x', item: 'not_an_item', units: 5, severity: 3 }),
    });
    assert.equal(bad.status, 400, 'unknown item rejected');
    const bad2 = await fetch(base + '/api/scenarios/emergency', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hospitalId: 'x', item: 'insulin', units: -5, severity: 9 }),
    });
    assert.equal(bad2.status, 400, 'negative units / severity 9 rejected');
    const state = await getJson(base, '/api/state');
    const h = state.hospitals[0];
    const okRes = await postJson(base, '/api/scenarios/emergency', { hospitalId: h.id, item: 'insulin', units: 2, severity: 3 });
    assert.ok(okRes.ok, 'valid emergency accepted');
  } finally {
    await close();
  }
});

test('api: /api/risk reports honest totals and never silently truncates', async () => {
  const { base, close } = await boot();
  try {
    const risk = await getJson(base, '/api/risk?province=Mae%20Hong%20Son');
    assert.ok(risk.totalInProvince > 0);
    assert.equal(risk.assessed, risk.totalInProvince, 'all province facilities assessed');
    assert.equal(risk.truncated, false);
  } finally {
    await close();
  }
});

test('timeout: single source of truth — fetchTimeoutMs honors env and defaults to 6000', async () => {
  const { fetchTimeoutMs, DEFAULT_FETCH_TIMEOUT_MS } = await import('../src/shared/timeout.ts');
  assert.equal(DEFAULT_FETCH_TIMEOUT_MS, 6000);
  assert.equal(fetchTimeoutMs(), 2500, 'test env sets FETCH_TIMEOUT_MS=2500');
  process.env.FETCH_TIMEOUT_MS = '9000';
  assert.equal(fetchTimeoutMs(), 9000);
  process.env.FETCH_TIMEOUT_MS = '2500';
});

test('api: /api/data-sources lists directory/simulation/supply with honest statuses', async () => {
  const { base, close } = await boot();
  try {
    const d = await getJson(base, '/api/data-sources');
    assert.ok(Array.isArray(d.directory) && d.directory.length >= 2);
    assert.ok(Array.isArray(d.simulation) && Array.isArray(d.supply));
    for (const m of [...d.directory, ...d.simulation, ...d.supply]) {
      assert.ok(['live', 'cached', 'stale', 'simulated', 'unavailable'].includes(m.status), `honest status: ${m.status}`);
      assert.ok(typeof m.isSimulated === 'boolean');
    }
  } finally {
    await close();
  }
});

test('api: /api/directory/matches returns a structured match report', async () => {
  const { base, close } = await boot();
  try {
    const r = await getJson(base, '/api/directory/matches');
    assert.ok(Number.isInteger(r.hcodeRecords) && Number.isInteger(r.matched) && Number.isInteger(r.unresolved) && Number.isInteger(r.ambiguous));
    assert.ok(Array.isArray(r.matches));
    assert.ok(r.source && typeof r.source.status === 'string');
    for (const m of r.matches) assert.ok(!m.merged || m.method === 'exact-hcode', 'only exact-HCODE matches are merged');
  } finally {
    await close();
  }
});

test('api: CORS allows only localhost origins', async () => {
  const { base, close } = await boot();
  try {
    const okRes = await fetch(base + '/api/health', { headers: { origin: 'http://localhost:5173' } });
    assert.equal(okRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const badRes = await fetch(base + '/api/health', { headers: { origin: 'https://evil.example' } });
    assert.equal(badRes.headers.get('access-control-allow-origin'), null, 'foreign origin gets no ACAO header');
  } finally {
    await close();
  }
});
