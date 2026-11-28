import { useEffect, useState } from 'react';
import type { EngineEvent, WorldState } from '../../engine/index.ts';

interface StateResponse extends WorldState {
  events: EngineEvent[];
  predictions: unknown[];
}

/** Polls the backend /api/state endpoint — the backend owns the simulation. */
export function useBackendState(pollMs = 200) {
  const [state, setState] = useState<WorldState | null>(null);
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [backendUp, setBackendUp] = useState(true);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch('/api/state');
        if (!r.ok) throw new Error(String(r.status));
        const data = (await r.json()) as StateResponse;
        if (!alive) return;
        setBackendUp(true);
        setEvents(data.events ?? []);
        const { events: _e, predictions: _p, ...rest } = data;
        setState(rest as WorldState);
      } catch {
        if (alive) setBackendUp(false);
      }
    };
    load();
    const id = setInterval(load, pollMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [pollMs]);

  return { state, events, backendUp };
}
