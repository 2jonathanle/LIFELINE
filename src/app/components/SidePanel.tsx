// Right-hand control panel (dark): modes, region picker, facilities +
// simulated inventory, missions, AI analyst decisions, data-source badges.
import { useEffect, useState } from 'react';
import type { WorldState } from '../../engine/index.ts';
import type { BackendClient } from '../api.ts';
import { CATALOG, hoursUntilStockout, shortageRisks } from '../../engine/inventory.ts';
import type { ItemId } from '../../shared/types.ts';

const fmtMin = (m: number): string => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

interface Region { name: string; capital: [number, number]; }

interface Props {
  state: WorldState;
  engine: BackendClient;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onFocusProvince: (p: { name: string; capital: [number, number] } | null) => void;
}

export default function SidePanel({ state, engine, selectedId, onSelect, onFocusProvince }: Props) {
  const [regions, setRegions] = useState<Region[]>([]);
  const selected = state.hospitals.find((h) => h.id === selectedId) ?? null;
  const activeMissions = state.missions.filter((m) => m.status === 'active');

  useEffect(() => {
    fetch('/api/regions').then((r) => r.json()).then((d) => setRegions(d.regions)).catch(() => {});
  }, []);

  return (
    <div className="flex h-full w-[340px] flex-col gap-2 overflow-y-auto border-l border-slate-800 bg-[#0b0e13] p-3 text-sm">
      {/* header */}
      <div className="panel p-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-black tracking-tight text-orange-400">LIFELINE</h1>
          <span className="mono text-[10px] text-slate-500">THAILAND · SIMULATED OPS</span>
        </div>
        <p className="mt-0.5 text-[11px] text-slate-500">Intelligent medical logistics — no community beyond reach.</p>
        <div className="mt-2 flex gap-1">
          {(['demo', 'real-world'] as const).map((m) => (
            <button
              key={m}
              onClick={() => void engine.setMode(m)}
              className={`rounded px-2 py-1 text-[10px] font-bold ${state.mode === m ? 'bg-orange-500 text-black' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'}`}
            >
              {m === 'demo' ? 'DEMO MODE' : 'REAL-WORLD DATA'}
            </button>
          ))}
        </div>
        <div className="mt-2">
          <div className="panel-title mb-1">Operational region</div>
          <select
            className="w-full rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200"
            value={state.region}
            onChange={(e) => {
              const r = regions.find((x) => x.name === e.target.value);
              void engine.setRegion(e.target.value);
              onFocusProvince(r ?? null);
            }}
          >
            {regions.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
          </select>
        </div>
        <div className="mt-2 space-y-0.5">
          {state.dataSources.map((d, i) => (
            <div key={i} className="flex items-center justify-between gap-1 text-[9px] text-slate-500">
              <span className="truncate" title={d.source}>{d.source.split('—')[0].trim()}</span>
              <span className={`shrink-0 rounded px-1 font-bold ${d.status === 'live' ? 'bg-emerald-900 text-emerald-400' : d.status === 'cached' || d.status === 'stale' ? 'bg-cyan-900 text-cyan-400' : d.status === 'simulated' ? 'bg-slate-800 text-slate-400' : 'bg-red-900 text-red-400'}`}>
                {d.status.toUpperCase()}{d.isSimulated ? '·SIM' : ''}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-4 gap-1 text-center mono text-[11px]">
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-orange-400">{state.stats.missionsDispatched}</div><div className="text-[9px] text-slate-500">dispatched</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-cyan-300">{state.stats.predictiveDispatches}</div><div className="text-[9px] text-slate-500">predictive</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-emerald-400">{state.stats.deliveriesCompleted}</div><div className="text-[9px] text-slate-500">delivered</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-slate-200">{fmtMin(state.stats.totalTimeSavedMin)}</div><div className="text-[9px] text-slate-500">saved/road</div></div>
        </div>
      </div>

      {/* facilities */}
      <div className="panel p-3">
        <div className="panel-title">Facilities — {state.region}</div>
        {state.hospitals.map((h) => {
          const risks = shortageRisks(h);
          return (
            <button key={h.id} onClick={() => onSelect(h.id)} className={`mt-1 block w-full rounded-md border p-1.5 text-left ${selectedId === h.id ? 'border-orange-500/70 bg-orange-500/10' : 'border-slate-800 hover:bg-slate-800/50'}`}>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-200">{h.name}</span>
                <span className={`text-[9px] font-bold ${h.roadAccess ? 'text-slate-500' : 'text-red-400'}`}>{h.roadAccess ? 'road open' : 'ROAD CUT'}</span>
              </div>
              <div className="mt-1 h-1 w-full rounded bg-slate-800">
                <div className={`h-1 rounded ${h.urgency > 0.66 ? 'bg-red-500' : h.urgency > 0.33 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.round(h.urgency * 100)}%` }} />
              </div>
              {risks.length > 0 && (
                <div className="mt-0.5 text-[9px] text-cyan-400">{risks.map((r) => `${r.label} out in ${r.hoursLeft.toFixed(1)}h`).join(' · ')}</div>
              )}
            </button>
          );
        })}
        {selected && (
          <div className="mt-2 border-t border-slate-800 pt-2">
            <div className="text-[11px] font-bold text-slate-300">Simulated inventory — {selected.name}</div>
            {Object.entries(selected.inventory).map(([k, s]) => {
              const item = k as ItemId;
              const hl = hoursUntilStockout(s.units, s.consumptionPerHour);
              return (
                <div key={k} className="mt-0.5 flex items-center justify-between text-[10px]">
                  <span className="w-20 truncate text-slate-400">{CATALOG[item].label}</span>
                  <span className="mono text-slate-300">{s.units.toFixed(1)}</span>
                  <span className={hl < 8 ? 'font-bold text-red-400' : 'text-slate-500'}>{hl === Infinity ? '—' : `${hl.toFixed(1)}h left`}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* missions */}
      <div className="panel p-3">
        <div className="panel-title">Active missions</div>
        {activeMissions.length === 0 && <div className="mt-1 text-[11px] text-slate-600">none</div>}
        {activeMissions.map((m) => (
          <div key={m.id} className={`mt-1 rounded-md border p-1.5 text-[11px] ${m.kind === 'emergency' ? 'border-red-900 bg-red-950/60' : 'border-cyan-900 bg-cyan-950/50'}`}>
            <div className="flex justify-between">
              <span className="font-bold text-slate-200">{m.id} → {state.hospitals.find((h) => h.id === m.hospitalId)?.name}</span>
              <span className="mono text-slate-400">ETA {m.etaMinutes.toFixed(0)}m</span>
            </div>
            <div className="text-[10px] text-slate-400">
              {Object.entries(m.supplies).map(([k, v]) => `${v}× ${CATALOG[k as ItemId].label}`).join(', ')} · {m.routeDistanceKm.toFixed(0)} km · P{m.priority}
              {m.energyBudgetWh !== undefined && <> · {m.energyBudgetWh.toFixed(0)} Wh</>}
            </div>
          </div>
        ))}
      </div>

      {/* AI analyst */}
      <div className="panel p-3">
        <div className="panel-title">AI analyst — decisions</div>
        {state.explanations.slice(-3).reverse().map((x) => (
          <details key={x.id} className="mt-1 rounded-md border border-slate-800 p-1.5" open>
            <summary className="cursor-pointer text-[11px] font-semibold text-slate-300">[{fmtMin(x.atMin)}] {x.headline}</summary>
            <ul className="mt-1 list-disc pl-4 text-[10px] text-slate-400">
              {x.bullets.map((b, i) => <li key={i}>{b}</li>)}
            </ul>
          </details>
        ))}
      </div>

      <div className="pb-2 text-center text-[9px] text-slate-600">
        Facility locations real (OSM) · aircraft, inventories, weather, missions SIMULATED
      </div>
    </div>
  );
}
