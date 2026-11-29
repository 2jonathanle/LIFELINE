// Right-hand control panel (dark): modes, region picker, facilities +
// simulated inventory, missions, AI analyst decisions, data-source badges.
import { useEffect, useState } from 'react';
import type { WorldState } from '../../engine/index.ts';
import type { BackendClient } from '../api.ts';
import { CATALOG, hoursUntilStockout, shortageRisks } from '../../engine/inventory.ts';
import type { ItemId, ScenarioPreset } from '../../shared/types.ts';
import { SCENARIO_PRESETS } from '../../shared/types.ts';
import type { EngineEvent } from '../../engine/index.ts';
import EventTimeline from './EventTimeline.tsx';

const fmtMin = (m: number): string => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

interface Region { name: string; capital: [number, number]; }

/**
 * Searchable province dropdown. The native <select> renders an unreadable blank
 * popup under the dark OS theme in several browsers, so we use a custom panel:
 * readable options, contrast, max height + scroll, distinct selected/hover,
 * loading and error+retry states.
 */
function ProvinceSelect({
  value,
  regions,
  loading,
  error,
  pending,
  onRetry,
  onChange,
}: {
  value: string;
  regions: Region[];
  loading: boolean;
  error: string | null;
  pending: boolean;
  onRetry: () => void;
  onChange: (r: Region) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const list = regions.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="relative">
      <button
        type="button"
        disabled={pending}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-60"
      >
        <span className="truncate">{pending ? 'Switching…' : value || 'Select province…'}</span>
        <span className="ml-2 text-slate-500">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full rounded-md border border-slate-700 bg-[#10151d] p-1 shadow-2xl">
          {loading && <div className="px-2 py-1.5 text-[11px] text-slate-500">Loading provinces…</div>}
          {error && (
            <div className="px-2 py-1.5 text-[11px]">
              <div className="text-red-400">Failed to load provinces: {error}</div>
              <button onClick={onRetry} className="mt-1 rounded bg-slate-700 px-2 py-0.5 text-[10px] font-bold text-slate-200 hover:bg-slate-600">Retry</button>
            </div>
          )}
          {!loading && !error && (
            <>
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search 77 provinces…"
                className="mb-1 w-full rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
              />
              <ul className="max-h-56 overflow-y-auto">
                {list.length === 0 && <li className="px-2 py-1 text-[11px] text-slate-600">no matches</li>}
                {list.map((r) => (
                  <li key={r.name}>
                    <button
                      type="button"
                      onClick={() => { setOpen(false); setQ(''); onChange(r); }}
                      className={`block w-full rounded px-2 py-1 text-left text-[11px] ${
                        r.name === value
                          ? 'bg-orange-500/80 font-bold text-black'
                          : 'text-slate-300 hover:bg-slate-700 focus:bg-slate-700'
                      }`}
                    >
                      {r.name}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface Props {
  state: WorldState;
  engine: BackendClient;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onFocusProvince: (p: { name: string; capital: [number, number] } | null) => void;
  events: EngineEvent[];
}

export default function SidePanel({ state, engine, selectedId, onSelect, onFocusProvince, events }: Props) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [regionsError, setRegionsError] = useState<string | null>(null);
  const [regionPending, setRegionPending] = useState(false);
  const [modeSwitching, setModeSwitching] = useState<null | 'demo' | 'real-world'>(null);
  const [modeError, setModeError] = useState<string | null>(null);
  const [preset, setPreset] = useState<ScenarioPreset>('random');
  const [seedInput, setSeedInput] = useState('');
  const [scnBusy, setScnBusy] = useState(false);
  const [scnError, setScnError] = useState<string | null>(null);
  const selected = state.hospitals.find((h) => h.id === selectedId) ?? null;
  const activeMissions = state.missions.filter((m) => m.status === 'active');

  const loadRegions = () => {
    setRegionsLoading(true);
    setRegionsError(null);
    fetch('/api/regions')
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d) => { setRegions(d.regions); setRegionsLoading(false); })
      .catch((e) => { setRegionsError(String(e)); setRegionsLoading(false); });
  };
  useEffect(loadRegions, []);

  const switchMode = (m: 'demo' | 'real-world') => {
    if (modeSwitching) return; // ignore repeated clicks while a switch is running
    setModeSwitching(m);
    setModeError(null);
    engine.setMode(m)
      .catch((e) => setModeError(`Switch to ${m} failed: ${String(e)}`))
      .finally(() => setModeSwitching(null));
  };

  const runScenario = (p: ScenarioPreset, seed?: number, replay = false) => {
    if (scnBusy) return;
    setScnBusy(true);
    setScnError(null);
    (replay ? engine.replayScenario() : engine.generateScenario(p, seed))
      .catch((e) => setScnError(String(e)))
      .finally(() => setScnBusy(false));
  };

  const changeRegion = (r: Region) => {
    if (regionPending || r.name === state.region) return;
    setRegionPending(true);
    engine.setRegion(r.name)
      .then(() => onFocusProvince(r))
      .catch(() => {})
      .finally(() => setRegionPending(false));
  };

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
              disabled={modeSwitching !== null}
              onClick={() => switchMode(m)}
              className={`rounded px-2 py-1 text-[10px] font-bold disabled:opacity-60 ${
                state.mode === m && modeSwitching === null
                  ? 'bg-orange-500 text-black'
                  : modeSwitching === m
                    ? 'bg-orange-500/50 text-black'
                    : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
              }`}
            >
              {modeSwitching === m ? '⏳ SWITCHING…' : m === 'demo' ? 'DEMO MODE' : 'REAL-WORLD DATA'}
            </button>
          ))}
        </div>
        {modeError && <div className="mt-1 rounded bg-red-950/70 px-2 py-1 text-[10px] text-red-400">{modeError}</div>}
        {modeSwitching === null && state.mode && (
          <div className="mt-1 text-[9px] font-bold text-emerald-500">✓ {state.mode.toUpperCase()} READY</div>
        )}
        <div className="mt-2">
          <div className="panel-title mb-1">Operational region</div>
          <ProvinceSelect
            value={state.region}
            regions={regions}
            loading={regionsLoading}
            error={regionsError}
            pending={regionPending}
            onRetry={loadRegions}
            onChange={changeRegion}
          />
        </div>
        <div className="mt-2 space-y-0.5">
          {state.dataSources.map((d, i) => (
            <div key={i} className="flex items-center justify-between gap-1 text-[9px] text-slate-500">
              <span className="truncate" title={d.source}>{d.source.split('—')[0].trim()}</span>
              <span className={`shrink-0 rounded px-1 font-bold ${d.status === 'live' ? 'bg-emerald-900 text-emerald-400' : d.status === 'cached' || d.status === 'stale' ? 'bg-cyan-900 text-cyan-400' : d.status === 'simulated' ? 'bg-slate-800 text-slate-400' : 'bg-red-900 text-red-400'}`}>
                {d.status.toUpperCase()}{d.classification === 'simulated' || d.isSimulated ? '·SIM' : d.classification === 'historical' ? '·HIST' : d.classification === 'estimated' ? '·EST' : ''}
              </span>
            </div>
          ))}
        </div>
        {state.supplyChain && state.supplyChain.length > 0 && (
          <div className="mt-2">
            <div className="panel-title mb-1">Supply chain — {state.region}</div>
            {state.supplyChain.filter((n) => n.tier <= 3).map((n) => {
              const worst = n.items.reduce((m, it) => (it.stockoutRisk === 'stockout' ? 'stockout' : it.stockoutRisk === 'high' ? 'high' : it.stockoutRisk === 'low' && m !== 'high' && m !== 'stockout' ? 'low' : m), 'none' as 'none' | 'low' | 'high' | 'stockout');
              const color = worst === 'stockout' ? 'text-red-400' : worst === 'high' ? 'text-amber-400' : worst === 'low' ? 'text-cyan-400' : 'text-slate-500';
              return (
                <div key={n.id} className="mt-0.5 flex items-center justify-between text-[9px]">
                  <span className="truncate text-slate-400" title={n.name}>T{n.tier} · {n.name}</span>
                  <span className={`shrink-0 font-bold ${color}`}>{n.hypothetical ? 'HYPOTHETICAL · ' : ''}{worst.toUpperCase()}</span>
                </div>
              );
            })}
          </div>
        )}
        <div className="mt-2 grid grid-cols-4 gap-1 text-center mono text-[11px]">
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-orange-400">{state.stats.missionsDispatched}</div><div className="text-[9px] text-slate-500">dispatched</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-cyan-300">{state.stats.predictiveDispatches}</div><div className="text-[9px] text-slate-500">predictive</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-emerald-400">{state.stats.deliveriesCompleted}</div><div className="text-[9px] text-slate-500">delivered</div></div>
          <div className="rounded bg-slate-800/70 p-1"><div className="font-bold text-slate-200">{fmtMin(state.stats.totalTimeSavedMin)}</div><div className="text-[9px] text-slate-500">saved/road</div></div>
        </div>
      </div>

      {/* seeded scenario controls — drive the real simulation engine */}
      <div className="panel p-3">
        <div className="panel-title">Scenario — {state.scenario ? state.scenario.label : 'none active (SIMULATED events)'}</div>
        <div className="mt-1 flex gap-1">
          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value as ScenarioPreset)}
            className="w-full rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-200"
          >
            {SCENARIO_PRESETS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div className="mt-1 flex gap-1">
          <input
            value={seedInput}
            onChange={(e) => setSeedInput(e.target.value.replace(/[^0-9]/g, ''))}
            placeholder={state.scenario ? `seed ${state.scenario.seed}` : 'seed (blank = random)'}
            className="w-full rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-200"
          />
        </div>
        <div className="mt-1 flex gap-1">
          <button disabled={scnBusy} onClick={() => runScenario(preset, seedInput ? Number(seedInput) : undefined)}
            className="flex-1 rounded bg-orange-500 px-1 py-1 text-[10px] font-bold text-black hover:bg-orange-400 disabled:opacity-60">
            {scnBusy ? '…' : 'NEW SCENARIO'}
          </button>
          <button disabled={scnBusy} onClick={() => runScenario('random')}
            className="flex-1 rounded bg-slate-700 px-1 py-1 text-[10px] font-bold text-slate-200 hover:bg-slate-600 disabled:opacity-60">RANDOMISE</button>
          <button disabled={scnBusy || !state.scenario} onClick={() => runScenario(preset, undefined, true)}
            className="flex-1 rounded bg-cyan-700 px-1 py-1 text-[10px] font-bold text-white hover:bg-cyan-600 disabled:opacity-60">REPLAY</button>
        </div>
        {scnError && <div className="mt-1 rounded bg-red-950/70 px-2 py-1 text-[10px] text-red-400">{scnError}</div>}
        {state.scenario && (
          <div className="mt-1 text-[9px] leading-relaxed text-slate-500">
            <div>id {state.scenario.id} · preset {state.scenario.preset} · {state.scenario.eventCount} scheduled events</div>
            <div className="mt-0.5 rounded bg-slate-900/70 p-1">
              <div className="font-bold text-slate-400">INITIAL CONDITIONS (SIMULATED)</div>
              <div>facilities {state.scenario.initial.facilitiesActive} active · drones {state.scenario.initial.dronesAvailable}/{state.scenario.initial.dronesTotal} available</div>
              <div>weather {state.scenario.initial.weatherLabel}</div>
              <div>blood at hubs {state.scenario.initial.bloodUnitsAtHubs} units · stock adjustments {state.scenario.initial.stockAdjustments}</div>
            </div>
          </div>
        )}
      </div>

      {/* real engine event timeline */}
      <EventTimeline events={events} />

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