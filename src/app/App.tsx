// LIFELINE command centre — dark satellite map + left nav rail + floating ops
// panels + right control panel. All operational state comes from the backend.
import { useState } from 'react';
import { backend } from './api.ts';
import { useBackendState } from './hooks/useEngine.ts';
import MapView from './components/MapView.tsx';
import OpsOverlay from './components/OpsOverlay.tsx';
import SidePanel from './components/SidePanel.tsx';
import NavRail from './components/NavRail.tsx';

export default function App() {
  const [speed, setSpeed] = useState(5);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [section, setSection] = useState('overview');
  const [showDirectory, setShowDirectory] = useState(true);
  const [showUnnamed, setShowUnnamed] = useState(false);
  const [focusProvince, setFocusProvince] = useState<{ name: string; capital: [number, number] } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => p.catch((e) => setActionError(String(e)));
  const { state, events, backendUp } = useBackendState(200);

  if (!state) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0b0e13] font-mono text-sm text-slate-400">
        {backendUp ? 'connecting to LIFELINE backend…' : 'backend not reachable — start it with: npm run server'}
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0b0e13]">
      <NavRail section={section} onSelect={setSection} />
      <div className="relative h-full flex-1">
        <MapView
          state={state}
          selectedId={selectedId}
          onSelect={setSelectedId}
          follow={follow}
          showDirectory={showDirectory}
          showUnnamed={showUnnamed}
          focusProvince={focusProvince}
        />
        <OpsOverlay
          state={state}
          events={events}
          selectedDroneId={selectedId && state.drones.some((d) => d.id === selectedId) ? selectedId : null}
          onSelectDrone={setSelectedId}
          section={section}
          onFocusProvince={setFocusProvince}
        />
        {/* top-right map controls */}
        <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
          <div className="panel flex items-center gap-2 px-3 py-2 text-[11px]">
            <label className="flex items-center gap-1"><input type="checkbox" checked={showDirectory} onChange={(e) => setShowDirectory(e.target.checked)} /> directory</label>
            <label className="flex items-center gap-1 text-slate-400"><input type="checkbox" checked={showUnnamed} onChange={(e) => setShowUnnamed(e.target.checked)} /> unnamed</label>
          </div>
          <div className="panel px-3 py-2 text-[11px]">
            <span className="mono text-slate-400">T+{state.timeMin.toFixed(1)}m</span>
            <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 font-bold text-orange-300">{state.mode.toUpperCase()}</span>
            <span className="ml-1 text-slate-400">{state.region}</span>
          </div>
        </div>
        {actionError && (
          <div className="absolute bottom-16 left-1/2 z-10 -translate-x-1/2 rounded-md border border-red-800 bg-red-950/90 px-3 py-1.5 text-[11px] font-bold text-red-300 shadow-xl">
            {actionError} <button onClick={() => setActionError(null)} className="ml-2 underline">dismiss</button>
          </div>
        )}
        {/* bottom bar: demo controls */}
        <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-slate-700/60 bg-[#0d121a]/85 px-3 py-2 shadow-xl backdrop-blur">
          <button
            onClick={() => run(backend.triggerFloodBlood())}
            className="rounded-md bg-red-600/90 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500"
          >
            🚨 Flood + blood emergency
          </button>
          <button
            onClick={() => run(backend.activateStorm())}
            className="rounded-md bg-amber-500/90 px-3 py-1.5 text-xs font-bold text-black hover:bg-amber-400"
          >
            ⛈ Storm cell
          </button>
          {[1, 5, 20].map((s) => (
            <button
              key={s}
              onClick={() => { setSpeed(s); run(backend.setSpeed(s)); }}
              className={`rounded px-2 py-1 text-xs font-bold ${speed === s ? 'bg-orange-500 text-black' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
            >
              {s}×
            </button>
          ))}
          <label className="flex items-center gap-1 text-[11px] text-slate-400">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow
          </label>
          <button onClick={() => { run(backend.reset()); setSelectedId(null); }} className="rounded bg-slate-700 px-2 py-1 text-xs font-bold text-slate-200 hover:bg-slate-600">
            Reset
          </button>
        </div>
      </div>
      <SidePanel
        events={events}
        state={state}
        engine={backend}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onFocusProvince={setFocusProvince}
      />
    </div>
  );
}
