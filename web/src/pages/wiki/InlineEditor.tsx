/**
 * Editing on the page itself: title and text, saved automatically a moment after typing stops. The server keeps one
 * version per ten minutes and tells watchers once editing has settled (ADR 32). If somebody else saved in between, saving
 * stops and both texts are shown.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, call } from '../../api';
import { ConflictPanel } from './ConflictPanel';
import type { WikiPage } from './queries';
import type { RichHandle } from './RichEditor';
import { RichField } from './RichField';

const SAVE_AFTER = 1000;
const RETRY_AFTER = 5000;

type Status = { kind: 'saved' | 'unsaved' | 'saving' } | { kind: 'error'; text: string };
const STATUS = { saved: 'Gespeichert', unsaved: 'Noch nicht gespeichert', saving: 'Speichert …' };

export function InlineEditor({ page, point, onDone }: { page: WikiPage; point?: { x: number; y: number }; onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(page.title);
  const [status, setStatus] = useState<Status>({ kind: 'saved' });
  const [conflict, setConflict] = useState<WikiPage | null>(null);
  const handle = useRef<RichHandle | null>(null);
  const titleNow = useRef(page.title);
  /** what the server has, and as which version */
  const saved = useRef({ title: page.title, body: page.body });
  const base = useRef(page.version);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inflight = useRef<Promise<boolean> | null>(null);
  const stopped = useRef(false);

  const current = () => ({ title: titleNow.current.replace(/\s+/g, ' ').trim(), body: handle.current?.getMarkdown() ?? saved.current.body });
  const dirty = () => {
    const c = current();
    return c.title !== saved.current.title || c.body !== saved.current.body;
  };

  const save = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    while (inflight.current) await inflight.current;
    if (!dirty()) return true;
    if (stopped.current) return false;
    const c = current();
    if (!c.title) {
      setStatus({ kind: 'error', text: 'Bitte einen Titel eingeben, vorher wird nicht gespeichert.' });
      return false;
    }
    setStatus({ kind: 'saving' });
    const run = async () => {
      try {
        const p = await call(api.wiki[':id'].$put({ param: { id: String(page.id) }, json: { ...c, baseVersion: base.current, autosave: true } }));
        const renamed = p.title !== saved.current.title;
        base.current = p.version;
        saved.current = c;
        qc.setQueryData(['wiki', 'page', page.id], p);
        if (renamed) void qc.invalidateQueries({ queryKey: ['wiki', 'tree'] });
        if (dirty()) schedule();
        else setStatus({ kind: 'saved' });
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          stopped.current = true;
          setStatus({ kind: 'error', text: 'Nicht gespeichert: Die Seite wurde inzwischen geändert.' });
          setConflict(await call(api.wiki[':id'].$get({ param: { id: String(page.id) } })).catch(() => null));
          return false;
        }
        const refused = e instanceof ApiError && e.status < 500;
        setStatus({ kind: 'error', text: refused ? `Nicht gespeichert: ${e.message}` : 'Speichern ging nicht. Dein Text bleibt hier stehen, es wird erneut versucht.' });
        if (!refused) timer.current = setTimeout(() => void save(), RETRY_AFTER);
        return false;
      }
    };
    inflight.current = run().finally(() => {
      inflight.current = null;
    });
    return inflight.current;
    // everything that changes is in refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, qc]);

  function schedule() {
    if (stopped.current) return;
    clearTimeout(timer.current);
    if (!dirty()) return setStatus({ kind: 'saved' });
    setStatus({ kind: 'unsaved' });
    timer.current = setTimeout(() => void save(), SAVE_AFTER);
  }

  useEffect(() => {
    // on a phone, leaving the app is often the last thing a page notices
    const hidden = () => document.visibilityState === 'hidden' && void save();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      clearTimeout(timer.current);
    };
  }, [save]);

  // leaving for another page saves first, and asks only if that did not work
  useBlocker({
    shouldBlockFn: async () => !(await save()) && !confirm('Deine letzten Änderungen sind nicht gespeichert. Seite trotzdem verlassen?'),
    enableBeforeUnload: () => dirty() || !!inflight.current,
  });

  async function done() {
    if (!(await save()) || dirty()) return;
    void qc.invalidateQueries({ queryKey: ['wiki'] });
    onDone();
  }

  function resolve(to: WikiPage, keepMine: boolean) {
    base.current = to.version;
    saved.current = { title: to.title, body: to.body };
    if (!keepMine) {
      titleNow.current = to.title;
      setTitle(to.title);
      handle.current?.setMarkdown(to.body);
      saved.current.body = handle.current?.getMarkdown() ?? to.body;
    }
    stopped.current = false;
    setConflict(null);
    if (keepMine) void save();
    else setStatus({ kind: 'saved' });
  }

  return (
    <>
      {conflict && <ConflictPanel conflict={conflict} body={current().body} keepLabel="Meine Fassung behalten und speichern" onKeep={() => resolve(conflict, true)} onDiscard={() => resolve(conflict, false)} />}
      <article className="card px-6 pt-4 pb-7 sm:px-8">
        {/* stays in sight on long pages, below the header of the app */}
        <div className="sticky top-16 z-10 -mx-6 mb-3 flex items-center gap-2 bg-white px-6 py-2 sm:-mx-8 sm:px-8">
          <p role="status" className={`mr-auto text-sm ${status.kind === 'error' ? 'text-danger-strong' : 'text-slate-500'}`}>
            {status.kind === 'error' ? status.text : STATUS[status.kind]}
          </p>
          <Link to="/wiki/$id/bearbeiten" params={{ id: String(page.id) }} className="btn-ghost shrink-0" aria-label="Als Markdown bearbeiten">Markdown</Link>
          <button type="button" className="btn-primary shrink-0" onClick={() => void done()} disabled={!!conflict}>Fertig</button>
        </div>
        <input
          className="mb-4 w-full rounded-lg border-0 bg-transparent font-display text-2xl font-semibold tracking-tight text-slate-900"
          aria-label="Titel"
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            titleNow.current = e.target.value;
            schedule();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handle.current?.focus();
            }
          }}
        />
        <RichField
          pageId={page.id}
          initial={page.body}
          onChange={schedule}
          onSave={() => void save()}
          onReady={(h) => {
            handle.current = h;
            // what the editor makes of the text without any change is not a change
            saved.current.body = h.getMarkdown();
          }}
          {...(point ? { point } : {})}
        />
      </article>
    </>
  );
}
