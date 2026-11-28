// LIFELINE command centre — map (left) + live panels (right). All operational
// state comes from the backend (polled /api/state); this app runs no simulation.
import { useState } from 'react';
import { backend } from './api.ts';
import { useBackendState } from './hooks/useEngine.ts';
import MapView from './components/MapView.tsx';
import SidePanel from './components/SidePanel.tsx';

export default function App() {
  const [speed, setSpeed] = useState(5);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const { state, events, backendUp } = useBackendState(200);

  if (!state) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-100 font-mono text-sm text-slate-600">
        {backendUp ? 'connecting to LIFELINE backend…' : 'backend not reachable — start it with: npm run server'}
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-100">
      <div className="relative h-full flex-1">
        <MapView state={state} selectedId={selectedId} onSelect={setSelectedId} follow={follow} />
        <div className="absolute left-3 top-3 rounded-md bg-white/90 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow">
          LIFELINE command centre — live from backend · green drone · dashed line = flight path · red circle = storm no-fly zone
        </div>
      </div>
      <SidePanel
        state={state}
        events={events}
        engine={backend}
        speed={speed}
        setSpeed={(s) => { setSpeed(s); void backend.setSpeed(s); }}
        onReset={() => { void backend.reset(); setSelectedId(null); }}
        selectedId={selectedId}
        onSelect={setSelectedId}
        follow={follow}
        setFollow={setFollow}
      />
    </div>
  );
}
