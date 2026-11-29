// Data transparency panel: every integration's honest status + classification
// (live / cached / stale / simulated / unavailable; real / historical / estimated).
// Sourced from GET /api/data-sources — never hard-coded.
import { useEffect, useState } from 'react';

interface SourceMeta {
  source: string;
  sourceUrl?: string;
  retrievedAt?: string;
  status: string;
  classification?: string;
  isSimulated: boolean;
  note?: string;
}
interface DataSourcesResponse {
  directory: SourceMeta[];
  simulation: SourceMeta[];
  supply: SourceMeta[];
  note: string;
}

const STATUS_STYLE: Record<string, string> = {
  live: 'bg-emerald-900 text-emerald-400',
  cached: 'bg-cyan-900 text-cyan-400',
  stale: 'bg-cyan-900 text-cyan-400',
  simulated: 'bg-slate-800 text-slate-400',
  unavailable: 'bg-red-900 text-red-400',
};

function Row({ m }: { m: SourceMeta }) {
  return (
    <div className="mt-1 rounded bg-slate-900/60 p-1.5">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[10px] font-semibold text-slate-300" title={m.source}>{m.source}</span>
        <span className={`shrink-0 rounded px-1 text-[8px] font-bold ${STATUS_STYLE[m.status] ?? 'bg-slate-800 text-slate-400'}`}>
          {m.status.toUpperCase()}{m.classification && m.classification !== m.status ? `·${m.classification.toUpperCase()}` : ''}
        </span>
      </div>
      {m.note && <div className="mt-0.5 text-[9px] leading-snug text-slate-500">{m.note}</div>}
    </div>
  );
}

export default function DataSourcesPanel() {
  const [data, setData] = useState<DataSourcesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/data-sources')
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(setData)
      .catch((e) => setError(String(e)));
  }, []);
  if (error) return <div className="panel p-3 text-[10px] text-red-400">data sources unavailable: {error}</div>;
  if (!data) return <div className="panel p-3 text-[10px] text-slate-500">loading data sources…</div>;
  return (
    <div className="panel pointer-events-auto max-h-[70vh] overflow-y-auto p-3">
      <div className="panel-title mb-1">Data sources & provenance</div>
      <div className="text-[9px] text-slate-500">{data.note}</div>
      <div className="mt-1 text-[9px] font-bold text-slate-400">DIRECTORY</div>
      {data.directory.map((m, i) => <Row key={i} m={m} />)}
      <div className="mt-2 text-[9px] font-bold text-slate-400">SIMULATION</div>
      {data.simulation.map((m, i) => <Row key={i} m={m} />)}
      <div className="mt-2 text-[9px] font-bold text-slate-400">SUPPLY DATA</div>
      {data.supply.map((m, i) => <Row key={i} m={m} />)}
    </div>
  );
}
