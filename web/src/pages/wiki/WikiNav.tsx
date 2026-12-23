/**
 * Context navigation of the wiki: in /wiki the page tree replaces the areas in the sidebar.
 * "Alle Bereiche" leads back to the normal navigation (without leaving the page).
 *
 * With wiki.manage pages can be dragged: onto the top/bottom edge of a page = before/after it, onto its middle =
 * as a sub-page, onto the wiki entry = to the end of the top level.
 * The menu „…“ of a page offers the same without a mouse, and adds and renames pages in the tree.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowLeft, ArrowUp, BookOpen, ChevronRight, CornerLeftUp, CornerRightDown, Ellipsis, FilePlus2, Images, Lock, Pencil, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { useWikiActions, useWikiTree, type WikiTreePage } from './queries';

type Pos = 'before' | 'after' | 'into';

export function WikiNav({ current, onBack }: { current?: number; onBack: () => void }) {
  const user = useUser();
  const canMove = can(user, 'wiki.manage');
  const tree = useWikiTree();
  const { move, rename, create } = useWikiActions();
  const navigate = useNavigate();
  /** the page whose title is being changed, or which gets a new subpage */
  const [writing, setWriting] = useState<{ id: number; what: 'rename' | 'add' } | null>(null);
  const pages = tree.data?.pages ?? [];
  const byId = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const byParent = useMemo(() => {
    const m = new Map<number | null, WikiTreePage[]>();
    for (const p of pages) m.set(p.parentId, [...(m.get(p.parentId) ?? []), p]);
    return m;
  }, [pages]);
  // the path to the current page is always open; more branches by a click on the arrow
  const path = useMemo(() => {
    const s = new Set<number>();
    for (let p = byId.get(current ?? -1); p; p = p.parentId === null ? undefined : byId.get(p.parentId)) s.add(p.id);
    return s;
  }, [byId, current]);
  // The arrow overrides the default (path to the current page open, the rest closed).
  // On a page change the path of the new page opens again, even if it was closed before.
  const [open, setOpen] = useState<Map<number, boolean>>(new Map());
  useEffect(() => {
    setOpen((o) => {
      const n = new Map(o);
      for (let pg = byId.get(current ?? -1); pg; pg = pg.parentId === null ? undefined : byId.get(pg.parentId)) n.delete(pg.id);
      return n;
    });
    // only on a page change, not every time the tree reloads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  const isOpen = (id: number) => open.get(id) ?? path.has(id);
  const toggle = (id: number) => setOpen((o) => new Map(o).set(id, !isOpen(id)));
  const expand = (id: number) => setOpen((o) => new Map(o).set(id, true));

  // --- Drag and drop ---
  const [dragId, setDragId] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ id: number | 'top'; pos: Pos } | null>(null);
  /** is `id` inside the dragged subtree? (nothing may be dropped there) */
  const insideDragged = (id: number) => {
    for (let p = byId.get(id); p; p = p.parentId === null ? undefined : byId.get(p.parentId)) if (p.id === dragId) return true;
    return false;
  };
  const posFor = (e: DragEvent<HTMLElement>): Pos => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'into';
  };
  const endDrag = () => {
    setDragId(null);
    setDrop(null);
  };
  function onDrop(target: WikiTreePage | 'top', pos: Pos) {
    const id = dragId;
    endDrag();
    if (id === null) return;
    if (target === 'top') return move.mutate({ id, parentId: null, beforeId: null });
    if (pos === 'into') {
      expand(target.id);
      return move.mutate({ id, parentId: target.id, beforeId: null });
    }
    const siblings = (byParent.get(target.parentId) ?? []).filter((x) => x.id !== id);
    const i = siblings.findIndex((x) => x.id === target.id);
    const beforeId = pos === 'before' ? target.id : (siblings[i + 1]?.id ?? null);
    move.mutate({ id, parentId: target.parentId, beforeId });
  }

  /** What the menu of a page offers this person */
  function entries(p: WikiTreePage): Entry[] {
    const siblings = byParent.get(p.parentId) ?? [];
    const i = siblings.findIndex((x) => x.id === p.id);
    const above = siblings[i - 1];
    const parent = p.parentId === null ? undefined : byId.get(p.parentId);
    const to = (parentId: number | null, beforeId: number | null) => () => move.mutate({ id: p.id, parentId, beforeId });
    /** what comes after the parent, to land directly below it */
    const afterParent = () => {
      const uncles = byParent.get(parent!.parentId) ?? [];
      return uncles[uncles.findIndex((x) => x.id === parent!.id) + 1]?.id ?? null;
    };
    return [
      ...(p.canEdit
        ? [
            { icon: FilePlus2, label: 'Neue Unterseite', run: () => { expand(p.id); setWriting({ id: p.id, what: 'add' as const }); } },
            { icon: Pencil, label: 'Umbenennen', run: () => setWriting({ id: p.id, what: 'rename' as const }) },
          ]
        : []),
      ...(canMove
        ? [
            ...(above ? [{ icon: ArrowUp, label: 'Nach oben', run: to(p.parentId, above.id) }] : []),
            ...(siblings[i + 1] ? [{ icon: ArrowDown, label: 'Nach unten', run: to(p.parentId, siblings[i + 2]?.id ?? null) }] : []),
            ...(above ? [{ icon: CornerRightDown, label: `Unter „${above.title}“`, run: () => { expand(above.id); to(above.id, null)(); } }] : []),
            ...(parent ? [{ icon: CornerLeftUp, label: 'Eine Ebene höher', run: () => to(parent.parentId, afterParent())() }] : []),
          ]
        : []),
    ];
  }

  const render = (parentId: number | null, depth: number): ReactNode => {
    const list = byParent.get(parentId) ?? [];
    const adding = writing?.what === 'add' && writing.id === parentId;
    if (list.length === 0 && !adding) return null;
    return (
      <ul className={depth ? 'mt-0.5 ml-4 border-l border-slate-200 pl-2' : 'space-y-0.5'}>
        {list.map((p) => {
          const kids = (byParent.get(p.id)?.length ?? 0) > 0;
          const active = p.id === current;
          const target = drop?.id === p.id ? drop.pos : null;
          return (
            <li key={p.id} className={dragId === p.id ? 'opacity-40' : ''}>
              <div
                draggable={canMove && writing?.id !== p.id}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(p.id));
                  setDragId(p.id);
                }}
                onDragEnd={endDrag}
                onDragOver={(e) => {
                  if (dragId === null || insideDragged(p.id)) return;
                  e.preventDefault();
                  const pos = posFor(e);
                  if (drop?.id !== p.id || drop.pos !== pos) setDrop({ id: p.id, pos });
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.id === p.id ? null : d));
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  onDrop(p, posFor(e));
                }}
                className={`group relative flex items-center rounded-lg ${active ? 'bg-brand-50' : 'hover:bg-slate-100'} ${target === 'into' ? 'ring-2 ring-brand-500 ring-inset' : ''} ${canMove ? 'cursor-grab active:cursor-grabbing' : ''}`}
              >
                {target === 'before' && <span className="pointer-events-none absolute inset-x-1 -top-px h-0.5 rounded bg-brand-600" />}
                {target === 'after' && <span className="pointer-events-none absolute inset-x-1 -bottom-px h-0.5 rounded bg-brand-600" />}
                {kids ? (
                  <button type="button" onClick={() => toggle(p.id)} className="flex size-7 shrink-0 items-center justify-center text-slate-400 hover:text-slate-700" aria-label={isOpen(p.id) ? 'Zuklappen' : 'Aufklappen'} aria-expanded={isOpen(p.id)}>
                    <ChevronRight className={`size-3.5 transition-transform ${isOpen(p.id) ? 'rotate-90' : ''}`} />
                  </button>
                ) : (
                  <span className="w-7 shrink-0" />
                )}
                {writing?.what === 'rename' && writing.id === p.id ? (
                  <TitleInput
                    label="Neuer Titel"
                    initial={p.title}
                    onClose={() => setWriting(null)}
                    onSave={(title) => {
                      setWriting(null);
                      if (title !== p.title) rename.mutate({ id: p.id, title });
                    }}
                  />
                ) : (
                  <>
                    <Link
                      to="/wiki/$id"
                      params={{ id: String(p.id) }}
                      draggable={false}
                      className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-sm ${active ? 'font-medium text-brand-700' : 'text-slate-600 group-hover:text-slate-900'}`}
                    >
                      <span className="truncate">{p.title}</span>
                      {p.restricted && <Lock className="size-3 shrink-0 text-slate-400" aria-label="eingeschränkt sichtbar" />}
                    </Link>
                    <PageMenu title={p.title} entries={entries(p)} />
                  </>
                )}
              </div>
              {((kids && isOpen(p.id)) || (writing?.what === 'add' && writing.id === p.id)) && render(p.id, depth + 1)}
            </li>
          );
        })}
        {adding && (
          <li className="pl-7">
            <TitleInput
              label="Titel der neuen Seite"
              initial=""
              onClose={() => setWriting(null)}
              onSave={(title) => {
                setWriting(null);
                create.mutate({ parentId, title }, { onSuccess: (p) => void navigate({ to: '/wiki/$id', params: { id: String(p.id) }, search: { bearbeiten: true } as never }) });
              }}
            />
          </li>
        )}
      </ul>
    );
  };

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="flex h-8 items-center gap-2 rounded-lg px-3 text-sm text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900">
        <ArrowLeft className="size-4" />
        Alle Bereiche
      </button>
      <Link
        to="/wiki"
        activeOptions={{ exact: true }}
        onDragOver={(e) => {
          if (dragId === null) return;
          e.preventDefault();
          if (drop?.id !== 'top') setDrop({ id: 'top', pos: 'into' });
        }}
        onDragLeave={() => setDrop((d) => (d?.id === 'top' ? null : d))}
        onDrop={(e) => {
          e.preventDefault();
          onDrop('top', 'into');
        }}
        className={`flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-semibold text-slate-900 hover:bg-slate-100 ${drop?.id === 'top' ? 'ring-2 ring-brand-500 ring-inset' : ''}`}
        activeProps={{ className: 'bg-brand-50 text-brand-700!' }}
      >
        <BookOpen className="size-[18px] text-slate-500" />
        Wiki
      </Link>
      <nav aria-label="Wiki-Seiten">
        {tree.isPending ? null : pages.length ? render(null, 0) : <p className="px-3 text-sm text-slate-500">Noch keine Seiten.</p>}
      </nav>
      <Link to="/wiki/medien" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900" activeProps={{ className: 'bg-brand-50 text-brand-700!' }}>
        <Images className="size-4 text-slate-500" />
        Medien
      </Link>
      {canMove && (
        <Link to="/wiki/papierkorb" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900" activeProps={{ className: 'bg-brand-50 text-brand-700!' }}>
          <Trash2 className="size-4 text-slate-500" />
          Papierkorb
        </Link>
      )}
      {canMove && pages.length > 1 && <p className="px-3 text-xs text-slate-500">Seiten lassen sich ziehen: auf den Rand zum Umsortieren, auf die Mitte als Unterseite.</p>}
      <ErrorText error={move.error ?? rename.error ?? create.error} />
      {tree.data?.canCreateTop && (
        <Link to="/wiki/neu" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
          <FilePlus2 className="size-4 text-slate-500" />
          Neuer Bereich
        </Link>
      )}
    </div>
  );
}

interface Entry {
  icon: LucideIcon;
  label: string;
  run: () => void;
}

/** „…“ beside a page: seen when pointing at the row or reaching it with the keyboard, always on touch screens */
function PageMenu({ title, entries }: { title: string; entries: Entry[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  if (!entries.length) return null;
  return (
    <div
      ref={ref}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        setOpen(false);
        ref.current?.querySelector('button')?.focus();
      }}
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Mehr zu „${title}“`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200 hover:text-slate-900 focus-visible:opacity-100 ${open ? '' : 'pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100'}`}
      >
        <Ellipsis className="size-4" />
      </button>
      {open && (
        <div role="menu" aria-label={`Seite „${title}“`} className="absolute top-full right-0 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
          {entries.map(({ icon: Icon, label, run }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-slate-700 hover:bg-slate-100"
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              <Icon className="size-4 shrink-0 text-slate-500" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Title in the tree: Enter saves, Escape or leaving the field gives up */
function TitleInput({ label, initial, onSave, onClose }: { label: string; initial: string; onSave: (title: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState(initial);
  return (
    <form
      className="min-w-0 flex-1 py-0.5 pr-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) onSave(title.trim());
      }}
    >
      <input
        className="input h-8 px-2"
        autoFocus
        aria-label={label}
        placeholder={label}
        maxLength={200}
        value={title}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={onClose}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      />
    </form>
  );
}
