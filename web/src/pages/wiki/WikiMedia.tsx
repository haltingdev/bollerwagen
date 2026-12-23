/**
 * Media library of the wiki: all images from pages the person may see (/wiki/medien), and the picker in the editor.
 * Removing (wiki.manage) only works if no page uses the image any more; the file itself is deleted later by the
 * cleanup of orphaned files.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, call } from '../../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { can, useUser } from '../../lib/auth';
import { fmtDate } from '../../lib/dates';
import { fmtSize } from '../../lib/files';

type Media = Awaited<ReturnType<typeof fetchMedia>>[number];
const fetchMedia = () => call(api.wiki.media.$get());
const useMedia = () => useQuery({ queryKey: ['wiki', 'media'], queryFn: fetchMedia });

const thumb = (m: Pick<Media, 'url'>) => `${m.url}?inline=1`;

export function WikiMediaPage() {
  const user = useUser();
  const media = useMedia();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'alle' | 'unbenutzt'>('alle');
  const remove = useMutation({
    mutationFn: (fileId: number) => call(api.wiki.media[':fileId'].$delete({ param: { fileId: String(fileId) } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['wiki'] }),
  });
  const list = (media.data ?? []).filter((m) => filter === 'alle' || !m.inUse);
  const manage = can(user, 'wiki.manage');

  return (
    <RequirePermission perm="wiki.view">
      <PageHeader title="Medien" description="Alle Bilder aus Wiki-Seiten, die du sehen kannst. Im Editor lassen sie sich über „Bild aus der Mediathek“ wiederverwenden." />
      <div className="mb-4 inline-flex rounded-lg bg-slate-100 p-1 text-sm">
        {(['alle', 'unbenutzt'] as const).map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-md px-3 py-1 font-medium ${filter === f ? 'bg-white shadow-sm' : 'text-slate-500'}`}>
            {f === 'alle' ? 'Alle' : 'Nicht mehr eingebunden'}
          </button>
        ))}
      </div>
      <ErrorText error={remove.error} />
      {media.isPending ? (
        <Loading />
      ) : list.length === 0 ? (
        <div className="card">
          <Empty>{filter === 'alle' ? 'Noch keine Bilder. Bilder fügst du beim Bearbeiten einer Seite ein.' : 'Alle Bilder sind eingebunden.'}</Empty>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((m) => (
            <li key={m.id} className="card flex flex-col overflow-hidden p-0">
              <a href={thumb(m)} target="_blank" rel="noreferrer" className="block aspect-[4/3] bg-slate-50">
                <img src={thumb(m)} alt={m.name} loading="lazy" className="size-full object-contain" />
              </a>
              <div className="flex flex-1 flex-col gap-2 p-4">
                <div className="truncate text-sm font-medium text-slate-900" title={m.name}>{m.name}</div>
                <div className="text-xs text-slate-500">
                  {fmtSize(m.size)} · {fmtDate(m.createdAt.slice(0, 10))}
                  {m.uploadedByName ? ` · ${m.uploadedByName}` : ''}
                </div>
                <div className="flex flex-wrap gap-1">
                  {m.pages.map((p) => (
                    <Link key={p.id} to="/wiki/$id" params={{ id: String(p.id) }} className={`badge ${p.inUse ? 'tone-neutral' : 'tone-muted line-through'}`} title={p.inUse ? 'eingebunden' : 'nicht mehr eingebunden'}>
                      {p.title}
                    </Link>
                  ))}
                </div>
                {manage && !m.inUse && (
                  <button className="link-danger mt-auto self-start" disabled={remove.isPending} onClick={() => confirm(`„${m.name}“ aus der Mediathek entfernen?`) && remove.mutate(m.id)}>
                    <Trash2 className="size-4" />
                    Entfernen
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </RequirePermission>
  );
}

/** Picker in the editor: thumbnails with search */
export function MediaPicker({ onPick }: { onPick: (m: Media) => void }) {
  const media = useMedia();
  const [q, setQ] = useState('');
  const list = (media.data ?? []).filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div>
      <input className="input mb-2 h-8" autoFocus placeholder="Bild suchen" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Bild suchen" />
      {media.isPending ? (
        <Loading />
      ) : list.length === 0 ? (
        <p className="px-2 py-3 text-sm text-slate-500">Keine Bilder in der Mediathek.</p>
      ) : (
        <ul className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto">
          {list.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onPick(m)} title={m.name} className="block aspect-square w-full overflow-hidden rounded-md border border-slate-200 bg-slate-50 hover:border-brand-500">
                <img src={thumb(m)} alt={m.name} loading="lazy" className="size-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Link to="/wiki/medien" className="mt-2 block px-1 text-xs text-brand-700 hover:underline">
        Mediathek öffnen
      </Link>
    </div>
  );
}
