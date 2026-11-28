import { useEffect, useState } from 'react';
import type { EngineEvent, WorldState } from '../../engine/index.ts';
import type { LogisticsEngine } from '../../engine/index.ts';

/** Drives the simulation: ticks the engine and exposes snapshots + events. */
export function useEngine(engine: LogisticsEngine, speed: number) {
  const [state, setState] = useState<WorldState>(() => ({ ...engine.getState() }));
  const [events, setEvents] = useState<EngineEvent[]>([]);

  useEffect(() => engine.subscribe((e) => setEvents((prev) => [...prev.slice(-29), e])), [engine]);

  useEffect(() => {
    setState({ ...engine.getState() });
    setEvents([]);
    const id = setInterval(() => {
      engine.tick(0.1 * speed); // 100 ms real time; speed = sim-minutes per real second
      setState({ ...engine.getState() });
    }, 100);
    return () => clearInterval(id);
  }, [engine, speed]);

  return { state, events };
}
