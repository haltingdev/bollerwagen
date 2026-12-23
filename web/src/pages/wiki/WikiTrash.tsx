/** Trash of the wiki (wiki.manage): deleted pages stay for 30 days */
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { api, call } from '../../api';
import { Empty, ErrorText, Loading, PageHeader, RequirePermission } from '../../components/ui';
import { fmtDate } from '../../lib/dates';
import { useWikiActions } from './queries';

export function WikiTrashPage() {
  return (
    <RequirePermission perm="wiki.manage">
      <PageHeader title="Papierkorb" description="Gelöschte Wiki-Seiten bleiben 30 Tage hier, mit allen Versionen und Kommentaren. Danach werden sie endgültig gelöscht." />
      <Trash />
    </RequirePermission>
  );
}

function Trash() {
  const trash = useQuery({ queryKey: ['wiki', 'trash'], queryFn: () => call(api.wiki.trash.$get()) });
  const { untrash, purge } = useWikiActions();
  if (trash.isPending) return <Loading />;
  return (
    <>
      <ErrorText error={trash.error ?? untrash.error ?? purge.error} />
      <section className="card">
        {trash.data?.length ? (
          <ul className="divide-y divide-slate-100">
            {trash.data.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-slate-900">{p.title}</div>
                  <div className="text-xs text-slate-500">
                    {p.parentTitle ? `aus „${p.parentTitle}“ · ` : ''}gelöscht am {fmtDate(p.deletedAt.slice(0, 10))}
                    {p.deletedByName ? ` von ${p.deletedByName}` : ''} · bleibt bis {fmtDate(p.keptUntil)}
                  </div>
                </div>
                <button type="button" className="btn-secondary" disabled={untrash.isPending} onClick={() => untrash.mutate(p.id)}>Wiederherstellen</button>
                <button type="button" className="link-danger" disabled={purge.isPending} onClick={() => confirm(`„${p.title}“ mit allen Versionen und Kommentaren endgültig löschen?`) && purge.mutate(p.id)}>
                  <Trash2 className="size-4" />
                  Endgültig löschen
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Der Papierkorb ist leer.</Empty>
        )}
      </section>
    </>
  );
}
