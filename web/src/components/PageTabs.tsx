import { Link, useRouterState } from '@tanstack/react-router';
import { useUser } from '../lib/auth';
import { useKitaSettings } from '../lib/kita';
import { tabsFor } from '../nav';

/**
 * Tabs at the top of pages that belong together (e.g. roster and its template), instead of a sidebar entry each.
 * nav.ts (`tabOf`) says which pages are tabs. Every tab keeps its own address.
 */
export function PageTabs() {
  const user = useUser();
  const settings = useKitaSettings();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const tabs = tabsFor(path, user, settings.data);
  if (tabs.length === 0) return null;
  // One shared switch (segments in a pill): filled = active page.
  // Larger and in the main colour, so that it stands out from grey switches within a page.
  // Left-aligned like the title below it. Mobile: full width, equal segments without icons, long words wrap; no sideways scrolling.
  return (
    <nav aria-label="Seiten in diesem Bereich" className="-mt-2 mb-6">
      <div className="grid w-full auto-cols-fr grid-flow-col gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-sm sm:flex sm:w-max sm:rounded-full">
        {tabs.map((t) => {
          const on = t.to === path;
          return (
            <Link
              key={t.to}
              to={t.to}
              aria-current={on ? 'page' : undefined}
              className={`flex min-h-9 min-w-0 items-center justify-center gap-2 rounded-xl px-2 py-1.5 text-center text-[13px] leading-tight font-medium break-words hyphens-auto transition sm:rounded-full sm:px-4 sm:text-sm sm:whitespace-nowrap ${on ? 'bg-brand-700 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}
            >
              <t.icon className={`hidden size-4 shrink-0 sm:block ${on ? 'text-white' : 'text-slate-400'}`} />
              {t.tab ?? t.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
