// Backend client — the UI talks to the Express backend over REST and never
// runs the simulation locally. Method names mirror the old engine facade so
// the panels didn't need to change.
import type { ItemId, OperatingMode, ScenarioPreset } from '../shared/types.ts';

export interface BackendClient {
  triggerFloodBlood(): Promise<void>;
  setRegion(region: string): Promise<void>;
  triggerFlood(input: { hospitalId: string; cause: string }): Promise<void>;
  triggerEmergency(input: {
    hospitalId: string;
    item: ItemId;
    units: number;
    severity: 1 | 2 | 3 | 4 | 5;
    note?: string;
  }): Promise<void>;
  activateStorm(stormId: string): Promise<void>;
  setSpeed(speed: number): Promise<void>;
  setMode(mode: OperatingMode): Promise<void>;
  reset(): Promise<void>;
  generateScenario(preset: ScenarioPreset, seed?: number): Promise<unknown>;
  replayScenario(): Promise<unknown>;
}

async function post(path: string, body?: unknown): Promise<void> {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
}

export const backend: BackendClient = {
  triggerFloodBlood: () => post('/api/scenarios/flood-blood'),
  setRegion: (region) => post('/api/config/region', { region }),
  triggerFlood: (input) => post('/api/scenarios/flood', input),
  triggerEmergency: (input) => post('/api/scenarios/emergency', input),
  activateStorm: () => post('/api/scenarios/storm-cell'),
  setSpeed: (speed) => post('/api/simulation/speed', { speed }),
  setMode: (mode) => post('/api/config/mode', { mode }),
  reset: () => post('/api/simulation/reset'),
  generateScenario: async (preset, seed) => {
    const r = await fetch('/api/scenarios/generate', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(seed === undefined ? { preset } : { preset, seed }),
    });
    if (!r.ok) throw new Error(`generate -> ${r.status}`);
    return r.json();
  },
  replayScenario: async () => {
    const r = await fetch('/api/scenarios/replay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (!r.ok) throw new Error(`replay -> ${r.status}`);
    return r.json();
  },
};
