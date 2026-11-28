// Right-hand command panel: triggers, stats, facilities, missions, drones, events, AI analyst.
import type { EngineEvent, WorldState } from '../../engine/index.ts';
import type { BackendClient } from '../api.ts';
import { CATALOG, hoursUntilStockout, shortageRisks } from '../../engine/inventory.ts';
import type { ItemId } from '../../shared/types.ts';

const fmtMin = (m: number): string => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

function BatteryBar({ pct }: { pct: number }) {
  const color = pct > 50 ? 'bg-emerald-500' : pct > 25 ? 'bg-amber-500' : 'bg-red-500';
  return (
    <div className="h-1.5 w-16 rounded bg-slate-200">
      <div className={`h-1.5 rounded ${color}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  );
}

function EventLine({ e }: { e: EngineEvent }) {
  const t = fmtMin(e.atMin);
  switch (e.type) {
    case 'emergency_declared':
      return <li className="text-red-700">[{t}] 🚨 EMERGENCY {CATALOG[e.item].label} ×{e.units} at {e.hospitalId} (sev {e.severity})</li>;
    case 'road_closed':
      return <li className="text-red-700">[{t}] 🚧 ROAD CUT: {e.hospitalId} — {e.cause}</li>;
    case 'storm_activated':
      return <li className="text-amber-700">[{t}] ⛈ STORM ACTIVE: {e.stormId}</li>;
    case 'shortage_predicted':
      return <li className="text-blue-700">[{t}] 📉 PREDICTED {CATALOG[e.item].label} stockout at {e.hospitalId} in {e.hoursLeft.toFixed(1)}h</li>;
    case 'mission_dispatched':
      return <li className="text-emerald-700">[{t}] ✈ DISPATCH {e.mission.id} {e.mission.droneId}→{e.mission.hospitalId} ({e.mission.kind}, P{e.mission.priority})</li>;
    case 'reroute':
      return <li className="text-amber-700">[{t}] 🔀 REROUTE {e.missionId} around {e.stormId}</li>;
    case 'mission_diverted':
      return <li className="text-amber-700">[{t}] 🔁 DIVERT {e.abortedMissionId} preempted</li>;
    case 'mission_aborted':
      return <li className="text-red-700">[{t}] ⚠ ABORT {e.missionId}: {e.reason}</li>;
    case 'mission_held':
      return <li className="text-amber-700">[{t}] ⏸ HELD at {e.hospitalId}: {e.reason}</li>;
    case 'delivered':
      return <li className="text-emerald-700">[{t}] ✅ DELIVERED {e.mission.id} at {e.mission.hospitalId}{e.timeSavedMin !== null ? ` — saved ${fmtMin(e.timeSavedMin)} vs road` : ' — road cut off'}</li>;
    case 'drone_returned':
      return <li className="text-slate-500">[{t}] 🏠 {e.droneId} returned to base</li>;
  }
}

interface Props {
  state: WorldState;
  events: EngineEvent[];
  engine: BackendClient;
  speed: number;
  setSpeed: (n: number) => void;
  onReset: () => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  follow: boolean;
  setFollow: (b: boolean) => void;
}

export default function SidePanel({ state, events, engine, speed, setSpeed, onReset, selectedId, onSelect, follow, setFollow }: Props) {
  const selected = state.hospitals.find((h) => h.id === selectedId) ?? null;
  const activeMissions = state.missions.filter((m) => m.status === 'active');

  return (
    <div className="flex h-full w-[400px] flex-col gap-3 overflow-y-auto bg-slate-100 p-3 text-sm text-slate-800">
      {/* header */}
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-extrabold tracking-tight text-emerald-600">LIFELINE</h1>
          <span className="font-mono text-xs text-slate-500">T+{fmtMin(state.timeMin)} · SIMULATED</span>
        </div>
        <p className="mt-0.5 text-xs text-slate-500">Intelligent medical logistics — no community beyond reach.</p>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {[1, 5, 20].map((s) => (
            <button
              key={s}
              onClick={() => setSpeed(s)}
              className={`rounded px-2 py-1 text-xs font-semibold ${speed === s ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700 hover:bg-slate-300'}`}
            >
              {s}×
            </button>
          ))}
          <label className="ml-1 flex items-center gap-1 text-xs text-slate-600">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow drone
          </label>
          <button onClick={onReset} className="ml-auto rounded bg-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-300">
            Reset
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1">
          <button
            onClick={() => {
              engine.triggerFlood({ hospitalId: 'pai_hospital', cause: 'Flash flooding cuts the Pai valley road (Route 1095)' });
              engine.triggerEmergency({ hospitalId: 'pai_hospital', item: 'blood_o_neg', units: 6, severity: 5, note: 'Mass-casualty incident at Pai Hospital — 6 units O− blood' });
            }}
            className="rounded bg-red-600 px-2 py-1.5 text-xs font-bold text-white hover:bg-red-700"
          >
            🚨 Flood + blood emergency @ Pai Hospital
          </button>
          <button
            onClick={() => engine.activateStorm('storm_pai_corridor')}
            className="rounded bg-amber-500 px-2 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
          >
            ⛈ Activate storm cell
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1">
          <span className="text-[10px] font-bold uppercase text-slate-500">Mode:</span>
          {(['demo', 'real-world'] as const).map((m) => (
            <button
              key={m}
              onClick={() => void engine.setMode(m)}
              className={`rounded px-2 py-1 text-[11px] font-bold ${state.mode === m ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}`}
            >
              {m === 'demo' ? 'DEMO (Thailand sim)' : 'REAL-WORLD DATA'}
            </button>
          ))}
        </div>
        <div className="mt-1 space-y-0.5">
          {state.dataSources.map((d, i) => (
            <div key={i} className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
              <span className="truncate" title={d.source}>{d.source.split('—')[0].trim()}</span>
              <span className={`shrink-0 rounded px-1 font-bold ${d.status === 'live' ? 'bg-emerald-100 text-emerald-700' : d.status === 'cached' || d.status === 'stale' ? 'bg-blue-100 text-blue-700' : d.status === 'simulated' ? 'bg-slate-200 text-slate-600' : 'bg-red-100 text-red-700'}`}>
                {d.status.toUpperCase()}{d.isSimulated ? '·SIM' : ''}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-4 gap-1 text-center font-mono text-[11px]">
          <div className="rounded bg-slate-100 p-1"><div className="font-bold">{state.stats.missionsDispatched}</div><div className="text-slate-500">dispatched</div></div>
          <div className="rounded bg-slate-100 p-1"><div className="font-bold">{state.stats.predictiveDispatches}</div><div className="text-slate-500">predictive</div></div>
          <div className="rounded bg-slate-100 p-1"><div className="font-bold">{state.stats.deliveriesCompleted}</div><div className="text-slate-500">delivered</div></div>
          <div className="rounded bg-slate-100 p-1"><div className="font-bold">{fmtMin(state.stats.totalTimeSavedMin)}</div><div className="text-slate-500">saved vs road</div></div>
        </div>
      </div>

      {/* facilities */}
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">Facilities</h2>
        {state.hospitals.map((h) => {
          const risks = shortageRisks(h);
          return (
            <button key={h.id} onClick={() => onSelect(h.id)} className={`mt-1 block w-full rounded border p-1.5 text-left ${selectedId === h.id ? 'border-emerald-500 bg-emerald-50' : 'border-slate-200 hover:bg-slate-50'}`}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">{h.name}</span>
                <span className={`text-[10px] font-bold ${h.roadAccess ? 'text-slate-400' : 'text-red-600'}`}>{h.roadAccess ? 'road open' : 'ROAD CUT'}</span>
              </div>
              <div className="mt-1 h-1.5 w-full rounded bg-slate-200">
                <div
                  className={`h-1.5 rounded ${h.urgency > 0.66 ? 'bg-red-500' : h.urgency > 0.33 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${Math.round(h.urgency * 100)}%` }}
                />
              </div>
              {risks.length > 0 && (
                <div className="mt-0.5 text-[10px] text-blue-700">
                  {risks.map((r) => `${r.label} out in ${r.hoursLeft.toFixed(1)}h`).join(' · ')}
                </div>
              )}
            </button>
          );
        })}
        {selected && (
          <div className="mt-2 border-t border-slate-200 pt-2">
            <div className="text-xs font-bold">Inventory — {selected.name}</div>
            {Object.entries(selected.inventory).map(([k, s]) => {
              const item = k as ItemId;
              const hl = hoursUntilStockout(s.units, s.consumptionPerHour);
              return (
                <div key={k} className="mt-1 flex items-center justify-between text-[11px]">
                  <span className="w-20 truncate">{CATALOG[item].label}</span>
                  <span className="font-mono">{s.units.toFixed(1)}</span>
                  <span className={hl < 8 ? 'font-bold text-red-600' : 'text-slate-500'}>
                    {hl === Infinity ? '—' : `${hl.toFixed(1)}h left`}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* drones + missions */}
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">Drones</h2>
        {state.drones.map((d) => (
          <div key={d.id} className="mt-1 flex items-center justify-between text-xs">
            <span className="font-semibold">{d.name}</span>
            <span className="text-slate-500">{d.status}{d.currentMissionId ? ` · ${d.currentMissionId}` : ''}</span>
            <div className="flex items-center gap-1">
              <BatteryBar pct={d.battery} />
              <span className="font-mono text-[10px]">{d.battery.toFixed(0)}%</span>
            </div>
          </div>
        ))}
        <h2 className="mt-3 text-xs font-bold uppercase tracking-wide text-slate-500">Active missions</h2>
        {activeMissions.length === 0 && <div className="mt-1 text-xs text-slate-400">none</div>}
        {activeMissions.map((m) => (
          <div key={m.id} className={`mt-1 rounded border p-1.5 text-xs ${m.kind === 'emergency' ? 'border-red-300 bg-red-50' : 'border-blue-200 bg-blue-50'}`}>
            <div className="flex justify-between">
              <span className="font-bold">{m.id} → {state.hospitals.find((h) => h.id === m.hospitalId)?.name}</span>
              <span className="font-mono">ETA {m.etaMinutes.toFixed(0)}m</span>
            </div>
            <div className="text-[11px] text-slate-600">
              {Object.entries(m.supplies).map(([k, v]) => `${v}× ${CATALOG[k as ItemId].label}`).join(', ')} · {m.routeDistanceKm.toFixed(0)} km · P{m.priority}
            </div>
          </div>
        ))}
      </div>

      {/* AI analyst */}
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">AI analyst — decisions</h2>
        {state.explanations.slice(-3).reverse().map((x) => (
          <details key={x.id} className="mt-1 rounded border border-slate-200 p-1.5" open>
            <summary className="cursor-pointer text-xs font-semibold">[{fmtMin(x.atMin)}] {x.headline}</summary>
            <ul className="mt-1 list-disc pl-4 text-[11px] text-slate-600">
              {x.bullets.map((b, i) => <li key={i}>{b}</li>)}
            </ul>
          </details>
        ))}
      </div>

      {/* event feed */}
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">Live event feed</h2>
        <ul className="mt-1 space-y-0.5 text-[11px]">
          {events.slice(-14).reverse().map((e, i) => <EventLine key={i} e={e} />)}
        </ul>
      </div>

      <div className="pb-2 text-center text-[10px] text-slate-400">
        All aircraft, inventories, weather and timings are simulated.
      </div>
    </div>
  );
}
