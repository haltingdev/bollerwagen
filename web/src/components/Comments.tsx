import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, CornerDownRight, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, call, type Comment } from '../api';
import { can, useUser } from '../lib/auth';
import { relTime } from '../lib/notifications';
import { Avatar, ErrorText } from './ui';

/** Comments on a subject (event, task, document …) with a watch switch */
export function Comments({ subjectId }: { subjectId: number }) {
  const qc = useQueryClient();
  const me = useUser();
  const key = ['comments', subjectId];
  const id = String(subjectId);
  const thread = useQuery({ queryKey: key, queryFn: () => call(api.subjects[':id'].comments.$get({ param: { id } })) });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const post = useMutation({
    mutationFn: (json: { body: string; parentId?: number | null }) => call(api.subjects[':id'].comments.$post({ param: { id }, json })),
    onSuccess: refresh,
  });
  const edit = useMutation({
    mutationFn: ({ cid, body }: { cid: number; body: string }) => call(api.subjects.comments[':id'].$patch({ param: { id: String(cid) }, json: { body } })),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (cid: number) => call(api.subjects.comments[':id'].$delete({ param: { id: String(cid) } })), onSuccess: refresh });
  const watch = useMutation({ mutationFn: (watching: boolean) => call(api.subjects[':id'].watch.$put({ param: { id }, json: { watching } })), onSuccess: refresh });
  const [replyTo, setReplyTo] = useState<number | null>(null);

  if (!thread.data) return <ErrorText error={thread.error} />;
  const all = thread.data.comments;
  const roots = all.filter((c) => !c.parentId);
  const moderate = can(me, 'comments.moderate');

  return (
    <div className="mt-5 border-t border-slate-100 pt-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <MessageSquare className="size-4 text-slate-500" />
          Kommentare {all.length > 0 && <span className="font-normal text-slate-500">({all.filter((c) => !c.deletedAt).length})</span>}
        </h3>
        <button className="btn-ghost h-8 text-xs" onClick={() => watch.mutate(!thread.data.watching)} disabled={watch.isPending} title="Bei neuen Kommentaren benachrichtigen">
          {thread.data.watching ? <Bell className="size-3.5" /> : <BellOff className="size-3.5" />}
          {thread.data.watching ? 'Beobachtet' : 'Beobachten'}
        </button>
      </div>
      <ul className="space-y-3">
        {roots.map((c) => (
          <li key={c.id}>
            <CommentItem c={c} canDelete={c.mine || moderate} onEdit={(body) => edit.mutate({ cid: c.id, body })} onDelete={() => remove.mutate(c.id)} onReply={() => setReplyTo(c.id)} />
            <ul className="mt-2 ml-9 space-y-2 border-l-2 border-slate-100 pl-3">
              {all
                .filter((r) => r.parentId === c.id)
                .map((r) => (
                  <li key={r.id}>
                    <CommentItem c={r} canDelete={r.mine || moderate} onEdit={(body) => edit.mutate({ cid: r.id, body })} onDelete={() => remove.mutate(r.id)} />
                  </li>
                ))}
              {replyTo === c.id && (
                <li>
                  <CommentBox autoFocus placeholder={`Antwort an ${c.authorName ?? '…'}`} saving={post.isPending} onCancel={() => setReplyTo(null)} onSubmit={(body) => post.mutate({ body, parentId: c.id }, { onSuccess: () => setReplyTo(null) })} />
                </li>
              )}
            </ul>
          </li>
        ))}
      </ul>
      {thread.data.canComment && <div className="mt-3"><CommentBox saving={post.isPending} onSubmit={(body, reset) => post.mutate({ body }, { onSuccess: reset })} /></div>}
      <ErrorText error={post.error ?? edit.error ?? remove.error ?? watch.error} />
    </div>
  );
}

function CommentItem({ c, canDelete, onEdit, onDelete, onReply }: { c: Comment; canDelete: boolean; onEdit: (b: string) => void; onDelete: () => void; onReply?: () => void }) {
  const [editing, setEditing] = useState(false);
  if (c.deletedAt) return <p className="text-xs text-slate-500">Kommentar entfernt</p>;
  return (
    <div className="group flex gap-2.5">
      <Avatar name={c.authorName ?? '?'} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
          <span className="font-semibold text-slate-800">{c.authorName ?? 'Ehemalige Person'}</span>
          <span className="text-slate-500">{relTime(c.createdAt)}{c.editedAt ? ' · bearbeitet' : ''}</span>
        </div>
        {editing ? (
          <CommentBox initial={c.body} autoFocus onCancel={() => setEditing(false)} onSubmit={(b) => { onEdit(b); setEditing(false); }} />
        ) : (
          <p className="text-sm whitespace-pre-line text-slate-700">{c.body}</p>
        )}
        {!editing && (
          <div className="mt-0.5 flex gap-3 text-xs text-slate-500 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            {onReply && <button className="inline-flex items-center gap-1 hover:text-slate-700" onClick={onReply}><CornerDownRight className="size-3" />Antworten</button>}
            {c.mine && <button className="inline-flex items-center gap-1 hover:text-slate-700" onClick={() => setEditing(true)}><Pencil className="size-3" />Bearbeiten</button>}
            {canDelete && <button className="inline-flex items-center gap-1 hover:text-danger" onClick={() => confirm('Kommentar entfernen?') && onDelete()}><Trash2 className="size-3" />Entfernen</button>}
          </div>
        )}
      </div>
    </div>
  );
}

function CommentBox({ initial = '', placeholder = 'Kommentar schreiben …', autoFocus, saving, onSubmit, onCancel }: { initial?: string; placeholder?: string; autoFocus?: boolean; saving?: boolean; onSubmit: (body: string, reset: () => void) => void; onCancel?: () => void }) {
  const [body, setBody] = useState(initial);
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) onSubmit(body.trim(), () => setBody(''));
      }}
    >
      <textarea
        className="input h-auto min-h-9 flex-1 py-1.5"
        rows={body.includes('\n') ? 3 : 1}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          if (e.key === 'Escape') onCancel?.();
        }}
      />
      <button className="btn-primary" disabled={saving || !body.trim()}>Senden</button>
      {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Abbrechen</button>}
    </form>
  );
}
