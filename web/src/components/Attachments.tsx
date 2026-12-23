import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Paperclip, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, call } from '../api';
import { can, useUser } from '../lib/auth';
import { ACCEPT, fmtSize, isImage, uploadFile } from '../lib/files';
import { ErrorText } from './ui';

/** Attachments of a subject (event, task, announcement, duty …): view, upload by click or drag */
export function Attachments({ subjectId }: { subjectId: number }) {
  const qc = useQueryClient();
  const me = useUser();
  const key = ['attachments', subjectId];
  const id = String(subjectId);
  const q = useQuery({ queryKey: key, queryFn: () => call(api.subjects[':id'].attachments.$get({ param: { id } })) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const remove = useMutation({ mutationFn: (aid: number) => call(api.subjects.attachments[':id'].$delete({ param: { id: String(aid) } })), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });

  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    try {
      const uploaded = [];
      for (const f of Array.from(list)) uploaded.push(await uploadFile(f));
      await call(api.subjects[':id'].attachments.$post({ param: { id }, json: { fileIds: uploaded.map((u) => u.id) } }));
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  if (!q.data) return <ErrorText error={q.error} />;
  const items = q.data.attachments;
  if (items.length === 0 && !q.data.canAdd) return null;
  const images = items.filter((a) => isImage(a.file.contentType));
  const others = items.filter((a) => !isImage(a.file.contentType));
  const moderate = can(me, 'comments.moderate');

  return (
    <div
      className={`mt-5 rounded-xl border-t border-slate-100 pt-4 ${over ? 'bg-brand-50 ring-2 ring-brand-300' : ''}`}
      onDragOver={(e) => {
        if (!q.data.canAdd) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (q.data.canAdd) void add(e.dataTransfer.files);
      }}
    >
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <Paperclip className="size-4 text-slate-500" />
          Dateien {items.length > 0 && <span className="font-normal text-slate-500">({items.length})</span>}
        </h3>
        {q.data.canAdd && (
          <>
            <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => void add(e.target.files)} aria-label="Dateien hochladen" />
            <button className="btn-ghost h-8 text-xs" disabled={busy} onClick={() => input.current?.click()}>
              <Upload className="size-3.5" />
              {busy ? 'Lädt hoch …' : 'Hinzufügen'}
            </button>
          </>
        )}
      </div>
      {images.length > 0 && (
        <ul className="mb-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
          {images.map((a) => (
            <li key={a.id} className="group relative">
              <a href={`${a.file.url}?inline=1`} target="_blank" rel="noreferrer" className="block aspect-square overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200">
                <img src={`${a.file.url}?inline=1`} alt={a.file.name} loading="lazy" className="size-full object-cover transition-opacity group-hover:opacity-90" />
              </a>
              {(a.mine || moderate) && (
                <button className="absolute top-1 right-1 hidden rounded-md bg-white/90 p-1 text-slate-500 shadow group-hover:block hover:text-danger" aria-label={`${a.file.name} entfernen`} onClick={() => confirm(`„${a.file.name}“ entfernen?`) && remove.mutate(a.id)}>
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <ul className="space-y-1">
          {others.map((a) => (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <FileText className="size-4 shrink-0 text-slate-500" />
              <a href={`${a.file.url}?inline=1`} target="_blank" rel="noreferrer" className="truncate font-medium text-brand-700 hover:text-brand-900">{a.file.name}</a>
              <span className="text-xs text-slate-500">{fmtSize(a.file.size)}{a.addedByName ? ` · ${a.addedByName}` : ''}</span>
              {(a.mine || moderate) && (
                <button className="ml-auto text-slate-300 hover:text-danger" aria-label={`${a.file.name} entfernen`} onClick={() => confirm(`„${a.file.name}“ entfernen?`) && remove.mutate(a.id)}>
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {items.length === 0 && q.data.canAdd && <p className="text-xs text-slate-500">Fotos oder Dokumente hierher ziehen oder „Hinzufügen“.</p>}
      <ErrorText error={error ?? remove.error} />
    </div>
  );
}
