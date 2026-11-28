// LIFELINE command centre — map (left) + live panels (right), driven by the
// logistics engine. Demo triggers are the two buttons in the header panel.
import { useState } from 'react';
import { LogisticsEngine } from '../engine/index.ts';
import { useEngine } from './hooks/useEngine.ts';
import MapView from './components/MapView.tsx';
import SidePanel from './components/SidePanel.tsx';

export default function App() {
  const [engine, setEngine] = useState(() => new LogisticsEngine());
  const [speed, setSpeed] = useState(5);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const { state, events } = useEngine(engine, speed);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-100">
      <div className="relative h-full flex-1">
        <MapView state={state} selectedId={selectedId} onSelect={setSelectedId} follow={follow} />
        <div className="absolute left-3 top-3 rounded-md bg-white/90 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow">
          LIFELINE command centre — simulated network · green=hub-adjacent calm, red=urgent · ✈ green drone · dashed line = flight path
        </div>
      </div>
      <SidePanel
        state={state}
        events={events}
        engine={engine}
        speed={speed}
        setSpeed={setSpeed}
        onReset={() => { setEngine(new LogisticsEngine()); setSelectedId(null); }}
        selectedId={selectedId}
        onSelect={setSelectedId}
        follow={follow}
        setFollow={setFollow}
      />
    </div>
  );
}
