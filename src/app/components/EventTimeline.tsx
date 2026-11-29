// Event timeline — renders the ENGINE's real event log (state.events from
// /api/state), chronologically ordered, with filters. Not a presentation-only
// sequence: every row is an event the simulation actually emitted.
import { useMemo, useState } from 'react';
import type { EngineEvent } from '../../engine/index.ts';

type Filter = 'all' | 'emergency' | 'blood' | 'drone' | 'inventory' | 'mission';

const LABELS: Record<string, string> = {
  emergency_declared: 'Emergency reported',
  road_closed: 'Road closed',
  storm_activated: 'Storm activated',
  shortage_predicted: 'Shortage predicted',
  mission_dispatched: 'Mission dispatched',
  reroute: 'Route changed (weather)',
  mission_diverted: 'Mission diverted',
  mission_aborted: 'Mission aborted',
  mission_held: 'Mission held (warning)',
  delivered: 'Delivery completed',
  drone_returned: 'Drone returned',
  hub_stockout: 'HUB STOCKOUT',
  request_blocked: 'Request blocked (no stock)',
  replenishment_arrived: 'Replenishment arrived',
};

function categoryOf(e: EngineEvent): Filter[] {
  switch (e.type) {
    case 'emergency_declared': return ['emergency', ...(e.item === 'blood_o_neg' || e.item === 'blood_o_pos' ? ['blood' as const] : [])];
    case 'mission_dispatched':
    case 'reroute':
    case 'mission_diverted':
    case 'mission_aborted':
    case 'mission_held':
    case 'delivered': return ['mission', 'drone'];
    case 'drone_returned': return ['drone'];
    case 'hub_stockout':
    case 'replenishment_arrived': return ['inventory'];
    case 'request_blocked': return ['inventory', 'emergency'];
    case 'shortage_predicted': return ['inventory', 'emergency'];
    default: return ['mission'];
  }
}

const OUTCOME_COLOR: Record<string, string> = {
  delivered: 'text-emerald-400',
  mission_aborted: 'text-red-400',
  mission_diverted: 'text-amber-400',
  mission_held: 'text-amber-400',
  hub_stockout: 'text-red-400',
  request_blocked: 'text-red-400',
  emergency_declared: 'text-orange-400',
  replenishment_arrived: 'text-cyan-300',
};

function fmtMin(m: number): string {
  return `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}m`;
}

function describe(e: EngineEvent): string {
  switch (e.type) {
    case 'emergency_declared': return `${e.units} units ${e.item} — sev ${e.severity}`;
    case 'mission_dispatched': return `${e.mission.droneId} → ${e.mission.hospitalId} (${Object.entries(e.mission.supplies).map(([k, v]) => `${v}×${k}`).join(', ')})`;
    case 'delivered': return `${e.mission.droneId} delivered to ${e.mission.hospitalId}`;
    case 'reroute': return `mission ${e.missionId} rerouted around ${e.stormId}`;
    case 'mission_diverted': return `${e.abortedMissionId}: ${e.reason}`;
    case 'mission_aborted': return `${e.missionId}: ${e.reason}`;
    case 'mission_held': return e.reason;
    case 'hub_stockout': return e.note;
    case 'request_blocked': return `${e.units}×${e.item} at ${e.hospitalId} — ${e.reason}`;
    case 'replenishment_arrived': return `${e.units}×${e.item} → ${e.hubId} (from tier ${e.fromTier})`;
    case 'shortage_predicted': return `${e.item} at ${e.hospitalId} — stockout in ${e.hoursLeft.toFixed(1)}h`;
    case 'road_closed': return `${e.hospitalId}: ${e.cause}`;
    case 'storm_activated': return e.stormId;
    case 'drone_returned': return e.droneId;
    default: return '';
  }
}

export default function EventTimeline({ events }: { events: EngineEvent[] }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState<number | null>(null);
  const ordered = useMemo(() => [...events].sort((a, b) => a.atMin - b.atMin), [events]);
  const shown = useMemo(
    () => (filter === 'all' ? ordered : ordered.filter((e) => categoryOf(e).includes(filter))),
    [ordered, filter],
  );
  const chips: [Filter, string][] = [
    ['all', 'ALL'], ['emergency', 'EMERGENCY'], ['blood', 'BLOOD'], ['drone', 'DRONE'], ['mission', 'MISSION'], ['inventory', 'INVENTORY'],
  ];
  return (
    <div className="panel p-3">
      <div className="panel-title">Event timeline — {events.length} engine events</div>
      <div className="mt-1 flex flex-wrap gap-1">
        {chips.map(([f, label]) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${filter === f ? 'bg-orange-500 text-black' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-2 max-h-64 space-y-0.5 overflow-y-auto pr-1">
        {shown.length === 0 && <div className="text-[10px] text-slate-600">No events yet — generate a scenario.</div>}
        {shown.map((e, i) => (
          <button
            key={`${e.type}-${e.atMin}-${i}`}
            onClick={() => setExpanded(expanded === i ? null : i)}
            className="block w-full rounded px-1 py-0.5 text-left hover:bg-slate-800/60"
          >
            <div className="flex items-center gap-1 text-[9px]">
              <span className="mono shrink-0 text-slate-500">{fmtMin(e.atMin)}</span>
              <span className={`shrink-0 font-bold ${OUTCOME_COLOR[e.type] ?? 'text-slate-300'}`}>{LABELS[e.type] ?? e.type}</span>
            </div>
            <div className="truncate text-[9px] text-slate-500">{describe(e)}</div>
            {expanded === i && 'explanation' in e && e.explanation && (
              <div className="mt-0.5 rounded bg-slate-900/80 p-1 text-[9px] text-slate-400">
                <div className="font-bold text-slate-300">{e.explanation.headline}</div>
                {e.explanation.bullets.map((b, j) => <div key={j}>• {b}</div>)}
              </div>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
