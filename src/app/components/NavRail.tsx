// Narrow vertical navigation rail (reference video layout).
interface Props {
  section: string;
  onSelect: (s: string) => void;
}

const ITEMS = [
  { id: 'overview', label: 'Overview', icon: '◎' },
  { id: 'fleet', label: 'Fleet', icon: '⟨⛓⟩' },
  { id: 'directory', label: 'Directory', icon: '✚' },
  { id: 'events', label: 'Events', icon: '≡' },
];

export default function NavRail({ section, onSelect }: Props) {
  return (
    <nav className="flex w-16 flex-col items-center gap-1 border-r border-slate-800 bg-[#0b0e13] py-4">
      <div className="mb-4 flex h-9 w-9 items-center justify-center rounded-lg bg-orange-500/15 text-lg font-black text-orange-400">
        L
      </div>
      {ITEMS.map((it) => (
        <button
          key={it.id}
          onClick={() => onSelect(it.id)}
          title={it.label}
          className={`flex w-12 flex-col items-center gap-0.5 rounded-lg py-2 text-[9px] font-semibold ${
            section === it.id ? 'bg-slate-800 text-orange-300' : 'text-slate-500 hover:bg-slate-800/60 hover:text-slate-300'
          }`}
        >
          <span className="text-base leading-none">{it.icon}</span>
          {it.label}
        </button>
      ))}
      <button
        onClick={() => onSelect('settings')}
        title="Data sources & provenance"
        className={`mt-auto flex w-12 flex-col items-center gap-0.5 rounded-lg py-2 text-[9px] font-semibold ${
          section === 'settings' ? 'bg-slate-800 text-orange-300' : 'text-slate-500 hover:bg-slate-800/60 hover:text-slate-300'
        }`}
      >
        <span className="text-base leading-none">⚙</span>
        Sources
      </button>
    </nav>
  );
}
