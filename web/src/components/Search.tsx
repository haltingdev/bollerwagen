import { useKitaSettings } from '../lib/kita';
/**
 * Global search (⌘K / Ctrl+K): pages and common actions from the navigation (filtered in the browser)
 * plus content from the server (/api/search), checked there against the same permissions as the pages.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Baby, BookOpen, CalendarRange, Clock, FileText, Folder, FolderKanban, HandHeart, History, Home, Newspaper, Search as SearchIcon, SquareCheckBig, UserPlus, UserRound, Wallet, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, call } from '../api';
import { can, useUser } from '../lib/auth';
import { ACTIONS, navFor, settingsFor, visible, type NavItem } from '../nav';

type Groups = Awaited<ReturnType<typeof fetchSearch>>;
const fetchSearch = (q: string) => call(api.search.$get({ query: { q } }));

const KIND_ICON: Record<string, LucideIcon> = {
  kind: Baby,
  person: UserRound,
  familie: Home,
  termin: CalendarRange,
  mitteilung: Newspaper,
  aufgabe: SquareCheckBig,
  projekt: FolderKanban,
  dienst: HandHeart,
  stundenkonto: Wallet,
  wiki: BookOpen,
  dokument: FileText,
  ordner: Folder,
  bewerbung: UserPlus,
  protokoll: History,
};

interface Row {
  key: string;
  title: string;
  subtitle?: string | null;
  link: string;
  icon: LucideIcon;
  /** kind for recently opened entries */
  kind: string;
}
interface Section {
  label: string;
  rows: Row[];
  more?: boolean;
}

/** as on the server: lower case, ß → ss, without umlauts and accents */
const fold = (s: string) => s.toLowerCase().replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '');

const words = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** as on the server: every search word must start a word */
function matchNav(items: NavItem[], text: string) {
  const terms = words(text);
  if (terms.length === 0) return [];
  return items
    .map((i) => {
      const label = fold(i.label);
      const hay = words([i.label, i.description ?? '', ...(i.keywords ?? [])].join(' '));
      if (!terms.every((t) => hay.some((w) => w.startsWith(t)))) return null;
      return { i, score: label.startsWith(terms[0]!) ? 0 : label.includes(terms[0]!) ? 1 : 2 };
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.score - b.score)
    .map((x) => x.i);
}

// Per account, and gone at sign-out: the titles name children, people and documents, and the next person at a
// shared device must not find them.
const recentKey = (userId: number) => `kita.search.recent.${userId}`;
function loadRecent(userId: number): Row[] {
  try {
    return (JSON.parse(localStorage.getItem(recentKey(userId)) ?? '[]') as Omit<Row, 'icon'>[]).map(withIcon);
  } catch {
    return [];
  }
}
function saveRecent(userId: number, r: Row) {
  try {
    const list = [r, ...loadRecent(userId).filter((x) => x.link !== r.link)].slice(0, 6).map(({ icon: _i, ...rest }) => rest);
    localStorage.setItem(recentKey(userId), JSON.stringify(list));
  } catch {
    /* private mode or similar: then there is no history */
  }
}
/** At sign-out; also removes the list older versions kept for all accounts together */
export function forgetRecentSearches(userId: number) {
  try {
    localStorage.removeItem(recentKey(userId));
    localStorage.removeItem('kita.search.recent');
  } catch {
    /* nothing stored */
  }
}
function withIcon(r: Omit<Row, 'icon'>): Row {
  return { ...r, icon: KIND_ICON[r.kind] ?? Clock };
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Button in the header; ⌘K / Ctrl+K opens the search, too */
export function SearchButton() {
  const [open, setOpen] = useState(false);
  // On close, return the focus to where it was before (search button or page)
  const opener = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const show = () => {
    opener.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  };
  const hide = () => {
    setOpen(false);
    setTimeout(() => opener.current?.focus?.(), 0);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (openRef.current) hide();
        else show();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={show}
        className="hidden h-9 w-full max-w-sm items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500 transition hover:border-slate-300 hover:bg-white md:flex"
      >
        <SearchIcon className="size-4" />
        <span className="flex-1 text-left">Suchen …</span>
        <kbd className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-sans text-[11px] font-medium text-slate-500">{isMac ? '⌘K' : 'Strg K'}</kbd>
      </button>
      <button type="button" className="btn-ghost size-9 px-0 md:hidden" onClick={show} aria-label="Suchen">
        <SearchIcon className="size-5" />
      </button>
      {/* Portal: the header has backdrop-blur and would otherwise be the containing block for position: fixed */}
      {open && createPortal(<SearchDialog onClose={hide} />, document.body)}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const user = useUser();
  const router = useRouter();
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 150);
    return () => clearTimeout(t);
  }, [text]);

  const remote = useQuery<Groups>({
    queryKey: ['search', debounced],
    queryFn: () => fetchSearch(debounced),
    enabled: debounced.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const settings = useKitaSettings().data;
  const sections = useMemo<Section[]>(() => {
    const q = text.trim();
    if (!q) {
      const recent = loadRecent(user.id);
      return recent.length ? [{ label: 'Zuletzt geöffnet', rows: recent }] : [];
    }
    const pages = [...navFor(user, settings, { tabs: true }), ...settingsFor(user, settings, { tabs: true })].flatMap((a) => a.items);
    const actions = ACTIONS.filter(visible(user, settings));
    const toRow = (kind: string) => (i: NavItem): Row => ({ key: `${kind}:${i.label}`, title: i.label, subtitle: i.description, link: i.to, icon: i.icon, kind });
    const out: Section[] = [];
    const pageHits = matchNav(pages, q).slice(0, 5).map(toRow('seite'));
    if (pageHits.length) out.push({ label: 'Seiten', rows: pageHits });
    const actionHits = matchNav(actions, q).slice(0, 3).map(toRow('aktion'));
    if (actionHits.length) out.push({ label: 'Aktionen', rows: actionHits });
    if (q.length >= 2)
      for (const g of remote.data ?? [])
        out.push({
          label: g.label,
          more: g.more,
          rows: g.hits.map((h) => withIcon({ key: `${g.kind}:${h.id}`, title: h.title, subtitle: h.subtitle, link: h.link, kind: g.kind })),
        });
    return out;
  }, [text, remote.data, user, settings]);

  const rows = sections.flatMap((s) => s.rows);
  useEffect(() => setActive(0), [text, remote.data]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function open(r: Row) {
    if (r.kind !== 'aktion') saveRecent(user.id, r);
    onClose();
    router.history.push(r.link);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && rows[active]) {
      e.preventDefault();
      open(rows[active]);
    } else if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'Tab') {
      // The focus stays in the dialog: results are picked with the arrow keys
      e.preventDefault();
    }
  }

  const q = text.trim();
  const loading = q.length >= 2 && (remote.isFetching || debounced !== q);
  let index = -1;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label="Suche">
      <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative w-full max-w-xl overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200">
        <div className="flex items-center gap-3 border-b border-slate-100 px-4">
          <SearchIcon className="size-5 shrink-0 text-slate-500" />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Seiten, Kinder, Termine, Dokumente …"
            className="h-14 w-full bg-transparent text-[15px] text-slate-900 outline-none placeholder:text-slate-500"
            role="combobox"
            aria-expanded="true"
            aria-controls="search-results"
            aria-activedescendant={rows[active] ? `search-row-${active}` : undefined}
          />
          <kbd className="hidden rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 sm:block">Esc</kbd>
        </div>
        <div ref={listRef} id="search-results" role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
          {sections.map((s) => (
            <div key={s.label} className="mb-1">
              <div className="eyebrow px-3 pb-1 pt-2">{s.label}</div>
              {s.rows.map((r) => {
                index += 1;
                const i = index;
                const Icon = r.icon;
                return (
                  <button
                    key={r.key}
                    id={`search-row-${i}`}
                    data-index={i}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === active}
                    onMouseMove={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => open(r)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ${i === active ? 'bg-brand-50' : ''}`}
                  >
                    <span className="icon-chip size-8 shrink-0 tone-neutral">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900">{r.title}</span>
                      {r.subtitle && <span className="block truncate text-xs text-slate-500">{r.subtitle}</span>}
                    </span>
                  </button>
                );
              })}
              {s.more && <div className="px-3 pb-1 text-xs text-slate-500">Weitere Treffer – Suche genauer eingeben</div>}
            </div>
          ))}
          {q && !loading && sections.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500">Nichts gefunden für „{q}“.</p>}
          {!q && sections.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500">Nach Seiten, Kindern, Personen, Terminen, Aufgaben oder Dokumenten suchen.</p>}
          {q.length === 1 && <p className="px-3 pb-2 text-xs text-slate-500">Für Inhalte mindestens 2 Zeichen eingeben.</p>}
          {loading && sections.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500">Suche …</p>}
        </div>
      </div>
    </div>
  );
}
