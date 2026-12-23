/**
 * Markdown editor for the wiki: text area with a toolbar, its own history (undo/redo) and shortcuts.
 * Its own history, because the native undo of the text area does not know what the toolbar inserts.
 *
 * Shortcuts: ⌘/Ctrl+Z undo, ⌘/Ctrl+⇧+Z or Ctrl+Y redo, ⌘/Ctrl+B bold, ⌘/Ctrl+I italic,
 * ⌘/Ctrl+K link, ⌘/Ctrl+S save (through onSave).
 */
import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Redo2,
  Table,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Strg+';

interface Snapshot {
  value: string;
  start: number;
  end: number;
}

/** Interface for custom tools (links to pages/documents, images) */
export interface EditorApi {
  /** insert text at the cursor or wrap the selection */
  wrap: (before: string, after?: string, placeholder?: string) => void;
  /** insert text as a paragraph of its own */
  insertBlock: (text: string) => void;
}

export function MarkdownEditor({
  value,
  onChange,
  onSave,
  preview,
  renderPreview,
  tools,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSave?: () => void;
  preview: ReactNode | null;
  renderPreview: (on: boolean) => void;
  /** extra tools at the right of the toolbar */
  tools?: (api: EditorApi) => ReactNode;
  placeholder?: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastTyping = useRef(0);
  const [, force] = useState(0); // update the undo/redo buttons
  const pendingSel = useRef<[number, number] | null>(null);
  /** selection before the next change (to restore it on undo) */
  const lastSel = useRef<[number, number]>([value.length, value.length]);
  const rememberSel = () => {
    const el = area.current;
    if (el) lastSel.current = [el.selectionStart, el.selectionEnd];
  };

  /** scroll position of the text area before a programmatic change; kept afterwards */
  const pendingScroll = useRef<number | null>(null);

  // set the selection after programmatic changes without the text area or page jumping
  useEffect(() => {
    const sel = pendingSel.current;
    const el = area.current;
    if (sel && el) {
      const top = pendingScroll.current ?? el.scrollTop;
      el.focus({ preventScroll: true });
      el.setSelectionRange(sel[0], sel[1]);
      el.scrollTop = top;
      pendingSel.current = null;
      pendingScroll.current = null;
    }
  });

  /** Current selection straight from the text area (buttons don't take the selection away) */
  const liveSel = (): [number, number] => {
    const el = area.current;
    return el ? [el.selectionStart, el.selectionEnd] : lastSel.current;
  };
  /** State before the change: the remembered selection while typing (the field has already changed), otherwise the current one */
  const current = (typing = false): Snapshot => {
    const [start, end] = typing ? lastSel.current : liveSel();
    return { value, start, end };
  };

  /** Applies a change; typing is grouped into steps of up to ~1 s */
  function commit(next: string, sel: [number, number] | null, typing = false) {
    const now = Date.now();
    if (!(typing && now - lastTyping.current < 1000 && past.current.length)) {
      past.current.push(current(typing));
      if (past.current.length > 200) past.current.shift();
    }
    lastTyping.current = typing ? now : 0;
    future.current = [];
    pendingSel.current = sel;
    if (sel) {
      lastSel.current = sel;
      pendingScroll.current = area.current?.scrollTop ?? null;
    }
    onChange(next);
    force((n) => n + 1);
  }

  function undo() {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(current());
    lastTyping.current = 0;
    pendingScroll.current = area.current?.scrollTop ?? null;
    pendingSel.current = [prev.start, prev.end];
    lastSel.current = [prev.start, prev.end];
    onChange(prev.value);
    force((n) => n + 1);
  }
  function redo() {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(current());
    lastTyping.current = 0;
    pendingScroll.current = area.current?.scrollTop ?? null;
    pendingSel.current = [next.start, next.end];
    lastSel.current = [next.start, next.end];
    onChange(next.value);
    force((n) => n + 1);
  }

  const wrap = (before: string, after = '', ph = '') => {
    const { start: s, end: e } = current();
    const sel = value.slice(s, e) || ph;
    commit(value.slice(0, s) + before + sel + after + value.slice(e), [s + before.length, s + before.length + sel.length]);
  };

  /** Puts a prefix before every selected line (heading, list, quote); pressing it again removes it */
  const prefixLines = (prefix: string | ((i: number) => string)) => {
    const { start: s, end: e } = current();
    const from = value.lastIndexOf('\n', s - 1) + 1;
    const toIdx = value.indexOf('\n', e);
    const to = toIdx === -1 ? value.length : toIdx;
    const lines = value.slice(from, to).split('\n');
    const pre = (i: number) => (typeof prefix === 'function' ? prefix(i) : prefix);
    const allHave = lines.every((l, i) => l.startsWith(pre(i)));
    const strip = (l: string) => l.replace(/^(#{1,6} |- \[[ x]\] |- |\d+\. |> )/, '');
    const next = lines.map((l, i) => (allHave ? l.slice(pre(i).length) : pre(i) + strip(l))).join('\n');
    commit(value.slice(0, from) + next + value.slice(to), [from, from + next.length]);
  };

  const insertBlock = (text: string) => {
    const { start: s, end: e } = current();
    const lead = s === 0 || value[s - 1] === '\n' ? (s > 1 && value[s - 2] !== '\n' ? '\n' : '') : '\n\n';
    const block = `${lead}${text}\n`;
    commit(value.slice(0, s) + block + value.slice(e), [s + block.length, s + block.length]);
  };

  const api: EditorApi = { wrap, insertBlock };

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    const run = (f: () => void) => {
      e.preventDefault();
      f();
    };
    if (k === 'z' && !e.shiftKey) run(undo);
    else if ((k === 'z' && e.shiftKey) || k === 'y') run(redo);
    else if (k === 'b') run(() => wrap('**', '**', 'fett'));
    else if (k === 'i') run(() => wrap('_', '_', 'kursiv'));
    else if (k === 'k') run(() => wrap('[', '](https://)', 'Linktext'));
    else if (k === 's' && onSave) run(onSave);
  }

  return (
    <div className="card p-0">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-slate-100 px-2 py-1.5" role="toolbar" aria-label="Formatierung">
        <ToolButton icon={Undo2} label={`Rückgängig (${MOD}Z)`} onClick={undo} disabled={preview !== null || past.current.length === 0} />
        <ToolButton icon={Redo2} label={`Wiederholen (${isMac ? '⌘⇧Z' : 'Strg+Y'})`} onClick={redo} disabled={preview !== null || future.current.length === 0} />
        <Sep />
        <ToolButton icon={Heading2} label="Überschrift" onClick={() => prefixLines('## ')} disabled={preview !== null} />
        <ToolButton icon={Heading3} label="Zwischenüberschrift" onClick={() => prefixLines('### ')} disabled={preview !== null} />
        <ToolButton icon={Bold} label={`Fett (${MOD}B)`} onClick={() => wrap('**', '**', 'fett')} disabled={preview !== null} />
        <ToolButton icon={Italic} label={`Kursiv (${MOD}I)`} onClick={() => wrap('_', '_', 'kursiv')} disabled={preview !== null} />
        <Sep />
        <ToolButton icon={List} label="Aufzählung" onClick={() => prefixLines('- ')} disabled={preview !== null} />
        <ToolButton icon={ListOrdered} label="Nummerierte Liste" onClick={() => prefixLines((i) => `${i + 1}. `)} disabled={preview !== null} />
        <ToolButton icon={ListChecks} label="Checkliste" onClick={() => prefixLines('- [ ] ')} disabled={preview !== null} />
        <ToolButton icon={Quote} label="Zitat / Hinweis" onClick={() => prefixLines('> ')} disabled={preview !== null} />
        <ToolButton icon={Table} label="Tabelle" onClick={() => insertBlock('| Spalte | Spalte |\n| --- | --- |\n| Inhalt | Inhalt |')} disabled={preview !== null} />
        <ToolButton icon={LinkIcon} label={`Link (${MOD}K)`} onClick={() => wrap('[', '](https://)', 'Linktext')} disabled={preview !== null} />
        {tools && (
          <>
            <Sep />
            {tools(api)}
          </>
        )}
        <div className="ml-auto inline-flex rounded-lg bg-slate-100 p-0.5 text-sm">
          <button type="button" aria-pressed={preview === null} onClick={() => renderPreview(false)} className={`rounded-md px-3 py-1 ${preview === null ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
            Schreiben
          </button>
          <button type="button" aria-pressed={preview !== null} onClick={() => renderPreview(true)} className={`rounded-md px-3 py-1 ${preview !== null ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
            Vorschau
          </button>
        </div>
      </div>
      {preview !== null ? (
        <div className="min-h-96 px-6 py-5">{preview}</div>
      ) : (
        <textarea
          ref={area}
          className="block min-h-96 w-full resize-y rounded-b-(--radius-card) border-0 px-5 py-4 font-mono text-sm leading-relaxed text-slate-800 focus:ring-0 focus:outline-none"
          value={value}
          onChange={(e) => {
            commit(e.target.value, null, true);
            lastSel.current = [e.target.selectionStart, e.target.selectionEnd];
          }}
          onSelect={rememberSel}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label="Inhalt"
        />
      )}
    </div>
  );
}

export function ToolButton({ icon: Icon, label, onClick, disabled, pressed }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className={`inline-flex size-8 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35 disabled:hover:bg-transparent ${pressed ? 'bg-slate-100 text-slate-900' : ''}`}
    >
      <Icon className="size-4" />
    </button>
  );
}

const Sep = () => <span className="mx-1 h-5 w-px bg-slate-200" aria-hidden />;

/** Small picker at a tool (page, document, image from the media library) */
export function ToolPopover({ icon, label, children }: { icon: LucideIcon; label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const toggle = () => {
    // not enough room on the right → open to the left (no sideways scrolling)
    const r = ref.current?.getBoundingClientRect();
    setAlignRight(!!r && r.left + 288 + 16 > window.innerWidth);
    setOpen((o) => !o);
  };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <ToolButton icon={icon} label={label} onClick={toggle} pressed={open} />
      {open && (
        <div className={`absolute top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] ${alignRight ? 'right-0' : 'left-0'}`}>
        <div className="w-full rounded-xl border border-slate-200 bg-white p-2 shadow-lg" role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
        </div>
      )}
    </div>
  );
}

/** Searchable list in a ToolPopover */
export function PickList<T>({ items, label, filterText, onPick, empty }: { items: T[]; label: (t: T) => ReactNode; filterText: (t: T) => string; onPick: (t: T) => void; empty: string }) {
  const [q, setQ] = useState('');
  const shown = items.filter((i) => filterText(i).toLowerCase().includes(q.trim().toLowerCase())).slice(0, 50);
  return (
    <div>
      <input className="input mb-2 h-8" autoFocus placeholder="Suchen" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Suchen" />
      <ul className="max-h-64 overflow-y-auto">
        {shown.map((i, n) => (
          <li key={n}>
            <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-sm text-slate-800 hover:bg-slate-100" onClick={() => onPick(i)}>
              {label(i)}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-3 text-sm text-slate-500">{empty}</li>}
      </ul>
    </div>
  );
}
