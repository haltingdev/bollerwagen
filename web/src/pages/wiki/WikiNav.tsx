/**
 * Context navigation of the wiki: in /wiki the page tree replaces the areas in the sidebar.
 * "Alle Bereiche" leads back to the normal navigation (without leaving the page).
 *
 * With wiki.manage pages can be dragged: onto the top/bottom edge of a page = before/after it, onto its middle =
 * as a sub-page, onto the wiki entry = to the end of the top level.
 * Without a mouse (keyboard, touch), the settings of a page offer the same.
 */
import { Link } from '@tanstack/react-router';
import { ArrowLeft, BookOpen, ChevronRight, FilePlus2, Images, Lock } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { ErrorText } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { useWikiActions, useWikiTree, type WikiTreePage } from './queries';

type Pos = 'before' | 'after' | 'into';

export function WikiNav({ current, onBack }: { current?: number; onBack: () => void }) {
  const user = useUser();
  const canMove = can(user, 'wiki.manage');
  const tree = useWikiTree();
  const { move } = useWikiActions();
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

  const render = (parentId: number | null, depth: number): ReactNode => {
    const list = byParent.get(parentId) ?? [];
    if (list.length === 0) return null;
    return (
      <ul className={depth ? 'mt-0.5 ml-4 border-l border-slate-200 pl-2' : 'space-y-0.5'}>
        {list.map((p) => {
          const kids = (byParent.get(p.id)?.length ?? 0) > 0;
          const active = p.id === current;
          const target = drop?.id === p.id ? drop.pos : null;
          return (
            <li key={p.id} className={dragId === p.id ? 'opacity-40' : ''}>
              <div
                draggable={canMove}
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
                <Link
                  to="/wiki/$id"
                  params={{ id: String(p.id) }}
                  draggable={false}
                  className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-sm ${active ? 'font-medium text-brand-700' : 'text-slate-600 group-hover:text-slate-900'}`}
                >
                  <span className="truncate">{p.title}</span>
                  {p.restricted && <Lock className="size-3 shrink-0 text-slate-400" aria-label="eingeschränkt sichtbar" />}
                </Link>
              </div>
              {kids && isOpen(p.id) && render(p.id, depth + 1)}
            </li>
          );
        })}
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
      {canMove && pages.length > 1 && <p className="px-3 text-xs text-slate-500">Seiten lassen sich ziehen: auf den Rand zum Umsortieren, auf die Mitte als Unterseite.</p>}
      <ErrorText error={move.error} />
      {tree.data?.canCreateTop && (
        <Link to="/wiki/neu" className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
          <FilePlus2 className="size-4 text-slate-500" />
          Neuer Bereich
        </Link>
      )}
    </div>
  );
}
