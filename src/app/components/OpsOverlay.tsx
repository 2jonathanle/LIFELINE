// Floating operational panels over the map (reference video): fleet overview,
// fleet list, selected drone telemetry, platform health, event log.
import type { EngineEvent, WorldState } from '../../engine/index.ts';
import { CATALOG } from '../../engine/inventory.ts';
import type { ItemId } from '../../shared/types.ts';

const fmtMin = (m: number): string => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`;

function statusColor(s: string): string {
  switch (s) {
    case 'outbound': case 'active': return 'bg-orange-500';
    case 'returning': return 'bg-cyan-500';
    case 'idle': return 'bg-emerald-500';
    case 'charging': return 'bg-amber-500';
    case 'held': return 'bg-slate-500';
    default: return 'bg-slate-600';
  }
}

export default function OpsOverlay({
  state,
  events,
  selectedDroneId,
  onSelectDrone,
  section,
}: {
  state: WorldState;
  events: EngineEvent[];
  selectedDroneId: string | null;
  onSelectDrone: (id: string | null) => void;
  section: string;
}) {
  const drones = state.drones;
  const available = drones.filter((d) => d.status === 'idle').length;
  const active = state.missions.filter((m) => m.status === 'active').length;
  const charging = drones.filter((d) => d.status === 'charging').length;
  const sel = drones.find((d) => d.id === selectedDroneId) ?? null;
  const selMission = sel?.currentMissionId ? state.missions.find((m) => m.id === sel.currentMissionId) : undefined;

  return (
    <div className="pointer-events-none absolute left-3 top-3 z-10 flex w-[330px] flex-col gap-2">
      {/* FLEET OVERVIEW */}
      <div className="panel pointer-events-auto p-3">
        <div className="panel-title mb-2">Fleet overview</div>
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-md bg-slate-800/60 p-2">
            <div className="text-[10px] uppercase text-slate-400">Drones online</div>
            <div className="mono text-lg font-bold text-emerald-400">{available}/{drones.length}</div>
          </div>
          <div className="rounded-md bg-slate-800/60 p-2">
            <div className="text-[10px] uppercase text-slate-400">Active missions</div>
            <div className="mono text-lg font-bold text-orange-400">{String(active).padStart(2, '0')}</div>
          </div>
          <div className="rounded-md bg-slate-800/60 p-2">
            <div className="text-[10px] uppercase text-slate-400">Delivered</div>
            <div className="mono text-lg font-bold text-cyan-300">{state.stats.deliveriesCompleted}</div>
          </div>
          <div className="rounded-md bg-slate-800/60 p-2">
            <div className="text-[10px] uppercase text-slate-400">Charging / held</div>
            <div className="mono text-lg font-bold text-amber-400">{charging}</div>
          </div>
        </div>
      </div>

      {/* SELECTED DRONE */}
      {sel && (
        <div className="panel pointer-events-auto p-3">
          <div className="mb-1 flex items-center justify-between">
            <div className="panel-title">Selected drone</div>
            <select
              className="rounded bg-slate-800 px-1 py-0.5 text-[11px] text-slate-200"
              value={sel.id}
              onChange={(e) => onSelectDrone(e.target.value)}
            >
              {drones.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold">{sel.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold text-black ${statusColor(sel.status)}`}>{sel.status.toUpperCase()}</span>
          </div>
          <div className="mt-1 text-[10px] text-slate-400">{sel.profileLabel ?? 'virtual aircraft'}</div>
          <div className="mt-2 space-y-1 text-[11px]">
            <div className="flex justify-between"><span className="text-slate-400">Battery</span><span className="mono">{sel.battery.toFixed(0)}% · {sel.energyWh?.toFixed(0)}/{sel.energyCapacityWh} Wh</span></div>
            <div className="h-1.5 rounded bg-slate-700"><div className={`h-1.5 rounded ${sel.battery > 50 ? 'bg-emerald-500' : sel.battery > 25 ? 'bg-amber-500' : 'bg-red-500'}`} style={{ width: `${sel.battery}%` }} /></div>
            <div className="flex justify-between"><span className="text-slate-400">Phase</span><span className="mono">{sel.phase ?? 'idle'}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Altitude</span><span className="mono">{sel.altitudeMslM !== undefined ? `${sel.altitudeMslM.toFixed(0)} m MSL` : '—'}{sel.aglM !== undefined ? ` · ${sel.aglM.toFixed(0)} m AGL` : ''}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Speed</span><span className="mono">{sel.speedKmh?.toFixed(1) ?? '0.0'} km/h</span></div>
            {selMission && (
              <div className="flex justify-between"><span className="text-slate-400">Mission</span><span className="mono">{selMission.id} · ETA {selMission.etaMinutes.toFixed(0)}m</span></div>
            )}
          </div>
        </div>
      )}

      {/* FLEET LIST */}
      {section === 'fleet' && (
        <div className="panel pointer-events-auto max-h-56 overflow-y-auto p-3">
          <div className="panel-title mb-1">Fleet list</div>
          {drones.map((d) => (
            <button key={d.id} onClick={() => onSelectDrone(d.id)} className={`mt-1 flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-slate-800 ${selectedDroneId === d.id ? 'bg-slate-800 ring-1 ring-cyan-500/60' : ''}`}>
              <span className="text-xs font-bold">{d.name}</span>
              <span className="mono text-[10px] text-slate-400">{d.speedKmh?.toFixed(1) ?? '—'} km/h · {d.altitudeMslM !== undefined ? `${d.altitudeMslM.toFixed(0)} m` : '—'}</span>
              <span className="flex items-center gap-1 text-[10px]"><span className={`status-dot ${statusColor(d.status)}`} />{d.status}</span>
            </button>
          ))}
        </div>
      )}

      {/* PLATFORM HEALTH */}
      <div className="panel pointer-events-auto p-3">
        <div className="panel-title mb-1">Platform health</div>
        <div className="grid grid-cols-2 gap-1">
          {state.dataSources.slice(0, 4).map((d, i) => (
            <div key={i} className="rounded bg-slate-800/60 px-2 py-1">
              <div className="flex items-center gap-1 text-[10px]">
                <span className={`status-dot ${d.status === 'live' ? 'bg-emerald-500' : d.status === 'cached' ? 'bg-cyan-500' : d.status === 'simulated' ? 'bg-slate-500' : 'bg-red-500'}`} />
                <span className="truncate text-slate-300" title={d.source}>{d.source.split('—')[0].trim().slice(0, 22)}</span>
              </div>
              <div className="mono text-[9px] uppercase text-slate-500">{d.status}{d.isSimulated ? ' · sim' : ''}</div>
            </div>
          ))}
        </div>
      </div>

      {/* EVENT LOG */}
      {(section === 'events' || section === 'overview') && (
        <div className="panel pointer-events-auto max-h-48 overflow-y-auto p-3">
          <div className="panel-title mb-1">Event log</div>
          <ul className="space-y-1 text-[10px]">
            {events.slice(-12).reverse().map((e, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="mono shrink-0 text-slate-500">{fmtMin(e.atMin)}</span>
                <span className={e.type === 'emergency_declared' || e.type === 'mission_aborted' ? 'text-red-400' : e.type === 'delivered' || e.type === 'mission_dispatched' ? 'text-emerald-400' : e.type.includes('storm') || e.type === 'reroute' || e.type === 'road_closed' ? 'text-orange-400' : 'text-slate-300'}>
                  {e.type.replace(/_/g, ' ')}
                  {e.type === 'emergency_declared' && ` ${CATALOG[(e as { item: ItemId }).item]?.label ?? ''}`}
                  {e.type === 'mission_dispatched' && ` ${(e as { mission: { id: string; droneId: string } }).mission.id}`}
                  {e.type === 'delivered' && ` ${(e as { mission: { id: string } }).mission.id}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
