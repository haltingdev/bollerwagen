import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { BookOpen, ChevronDown, ChevronLeft, Compass, LayoutGrid, ListChecks, LogOut, Menu, Pin, PinOff, Settings, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, call } from '../api';
import { can, useUser } from '../lib/auth';
import { useAnnouncementsUnread } from '../pages/announcements';
import { useKitaLogo, useKitaName, useKitaSettings } from '../lib/kita';
import { findNav, findSetting, navFor, type NavArea, type NavItem } from '../nav';
import { WikiNav } from '../pages/wiki';
import { NotificationBell } from './notifications';
import { forgetRecentSearches, SearchButton } from './Search';
import { useRoleLabel } from '../lib/roles';
import { Avatar } from './ui';
import { TooltipLayer } from './help';
import { GettingStartedToggle, RestartTour, WelcomeTour } from './Onboarding';
import { unsubscribeOnLogout } from '../lib/push';
import { InstallAppButton } from './PushSetup';
import { PageTabs } from './PageTabs';
import { SourceLink } from './SourceLink';
import { SubscriptionBanner } from './SubscriptionBanner';

function Logo() {
  const name = useKitaName();
  const logo = useKitaLogo();
  return (
    <Link to="/" className="flex items-center gap-2.5">
      <img src={logo ?? '/icon-192.png'} alt="" className="size-9 rounded-xl object-contain" />
      <span className="leading-tight">
        <span className="font-display block max-w-36 truncate text-[15px] font-semibold text-slate-900" title={name}>{name}</span>
        <span className="block text-[11px] font-medium text-slate-500">Verwaltung</span>
      </span>
    </Link>
  );
}

const OPEN_KEY = 'kita.nav.offen';
const pinKey = (userId: number | string) => `kita.nav.angeheftet.${userId}`;

function loadList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveList(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* e.g. private mode */
  }
}

/** Number of announcements that are unread or need to be acknowledged */
function AnnouncementBadge() {
  const user = useUser();
  const q = useAnnouncementsUnread(can(user, 'announcements.view'));
  const n = Math.max(q.data?.unread ?? 0, q.data?.toAcknowledge ?? 0);
  if (!n) return null;
  return <span className="ml-auto badge bg-brand-700 leading-none font-semibold text-white">{n}</span>;
}

/** Pins/unpins an entry in the quick access; appears when hovering the row */
function PinButton({ pinned, label, onClick }: { pinned: boolean; label: string; onClick: () => void }) {
  const Icon = pinned ? PinOff : Pin;
  return (
    <button
      type="button"
      onClick={onClick}
      title={pinned ? `„${label}“ lösen` : `„${label}“ oben anheften`}
      aria-label={pinned ? `${label} lösen` : `${label} oben anheften`}
      className="absolute top-1/2 right-1.5 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 opacity-0 transition group-hover/row:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-slate-200/70 hover:text-slate-700 focus-visible:opacity-100"
    >
      <Icon className="size-3.5" />
    </button>
  );
}

/** An area in the sidebar: row with icon and arrow, when open its entries indented without icons */
function NavAreaBlock({ area, open, current, active, onToggle, pinned, onPin, onItemClick }: { area: NavArea; open: boolean; current: boolean; active?: string; onToggle: () => void; pinned: string[]; onPin: (to: string) => void; onItemClick?: (to: string) => void }) {
  const Icon = area.icon ?? LayoutGrid;
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open} className={`${navLink} w-full ${current ? 'text-slate-900' : ''}`}>
        <Icon className="size-[18px] text-slate-500" />
        <span className="flex-1 text-left">{area.label}</span>
        <ChevronDown className={`size-4 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-0.5 mb-2 space-y-0.5">
          {area.items.map((i) => (
                <div key={i.to} className="group/row relative">
                  <Link
                    to={i.to}
                    aria-current={active === i.to ? 'page' : undefined}
                    // if the page is already in the quick access, it is highlighted there; here only the font changes
                    className={`${navLink} pr-9 pl-[42px] ${active === i.to ? (pinned.includes(i.to) ? 'text-brand-700!' : navActive) : ''}`}
                    onClick={() => onItemClick?.(i.to)}>
                    <span className="truncate">{i.label}</span>
                    {i.to === '/mitteilungen' && <AnnouncementBadge />}
                  </Link>
                  <PinButton pinned={pinned.includes(i.to)} label={i.label} onClick={() => onPin(i.to)} />
                </div>
          ))}
        </div>
      )}
    </div>
  );
}

const navLink = 'group flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900';
const navActive = 'bg-brand-50 text-brand-700! hover:bg-brand-50';

/** Avatar at the top right: menu with account and sign-out (click opens; click outside or Esc closes) */
function UserMenu({ onLogout }: { onLogout: () => void }) {
  const user = useUser();
  const roleLabel = useRoleLabel();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const path = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" className="flex rounded-full" onClick={() => setOpen((v) => !v)} aria-label="Konto-Menü" aria-haspopup="menu" aria-expanded={open}>
        <Avatar name={user.name} size="sm" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-2 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
          <div className="px-3 py-2">
            <div className="truncate text-sm font-semibold text-slate-900">{user.name}</div>
            <div className="truncate text-xs text-slate-500">{user.roles.map(roleLabel).join(', ') || 'keine Rolle'}</div>
          </div>
          <div className="my-1 border-t border-slate-100" />
          <Link to="/konto" role="menuitem" className={menuItem}>
            <UserRound className="size-4 text-slate-500" />
            Mein Konto
          </Link>
          <RestartTour className={`${menuItem} w-full`} icon={<Compass className="size-4 text-slate-500" />} onDone={() => setOpen(false)} />
          <GettingStartedToggle className={`${menuItem} w-full`} icon={<ListChecks className="size-4 text-slate-500" />} onDone={() => setOpen(false)} />
          <InstallAppButton role="menuitem" className={`${menuItem} w-full [&>svg]:text-slate-500`} onDone={() => setOpen(false)} />
          <div className="my-1 border-t border-slate-100" />
          <button type="button" role="menuitem" className={`${menuItem} w-full`} onClick={onLogout}>
            <LogOut className="size-4 text-slate-500" />
            Abmelden
          </button>
        </div>
      )}
    </div>
  );
}

const menuItem = 'flex h-9 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-100';

export function Layout() {
  const user = useUser();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const logout = useMutation({
    mutationFn: async () => {
      await unsubscribeOnLogout();
      return call(api.auth.logout.$post());
    },
    onSuccess: () => {
      // First set the user to null (→ the login form replaces all pages), then drop the remaining data
      forgetRecentSearches(user.id);
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    },
  });
  const settings = useKitaSettings();
  const areas = navFor(user, settings.data);
  const current = findNav(path);
  const setting = findSetting(path);
  const inSettings = path === '/einstellungen' || !!setting?.area.crumb;
  // Remember open areas (per browser); the area of the current page opens on load
  const [expanded, setExpanded] = useState<string[]>(() => loadList(OPEN_KEY));
  const toggleArea = (label: string) => {
    const next = expanded.includes(label) ? expanded.filter((l) => l !== label) : [...expanded, label];
    setExpanded(next);
    saveList(OPEN_KEY, next);
  };
  const currentArea = current?.area.label;
  // highlighted entry: also for sub-pages (/kinder/12) and tabs (/dienstplan/vorlage → roster)
  const activeTo = path === '/' ? undefined : (current?.item.tabOf ?? current?.item.to);
  useEffect(() => {
    if (currentArea) setExpanded((e) => (e.includes(currentArea) ? e : [...e, currentArea]));
  }, [currentArea]);
  // Quick access: only the overview is fixed, plus what the user pins (per user and browser)
  const [pinned, setPinned] = useState<string[]>(() => loadList(pinKey(user.id)));
  const togglePin = (to: string) => {
    const next = pinned.includes(to) ? pinned.filter((t) => t !== to) : [...pinned, to];
    setPinned(next);
    saveList(pinKey(user.id), next);
  };
  const visibleItems = areas.flatMap((a) => a.items);
  const quick = pinned.map((to) => visibleItems.find((i) => i.to === to)).filter((i): i is NavItem => !!i);

  // Close the mobile navigation on page change
  useEffect(() => {
    setOpen(false);
  }, [path]);

  // Context navigation: in the wiki the sidebar shows the page tree instead of the areas.
  // "Alle Bereiche" shows the areas for a moment; the next page change brings back the default view.
  const inWiki = path === '/wiki' || path.startsWith('/wiki/');
  const wikiParent = useRouterState({ select: (s) => (s.location.search as { parent?: number | string }).parent });
  const wikiPageId = Number(path.match(/^\/wiki\/(\d+)/)?.[1] ?? (path === '/wiki/neu' ? wikiParent : undefined)) || undefined;
  const [mainNav, setMainNav] = useState(false);
  useEffect(() => {
    setMainNav(false);
  }, [path]);
  const showWikiNav = inWiki && !mainNav && can(user, 'wiki.view');

  const areaNav = (
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          {inWiki && (
            <button type="button" onClick={() => setMainNav(false)} className="mb-4 flex h-8 w-full items-center gap-2 rounded-lg bg-slate-50 px-3 text-sm text-slate-600 hover:bg-slate-100">
              <BookOpen className="size-4" />
              Zurück zu den Wiki-Seiten
            </button>
          )}
          {/* Quick access: overview and pinned entries */}
          <div className="space-y-0.5">
            <Link to="/" className={navLink} activeProps={{ className: navActive }} activeOptions={{ exact: true }}>
              <LayoutGrid className="size-[18px] text-slate-500 group-[.bg-brand-50]:text-brand-700" />
              Übersicht
            </Link>
            {quick.map((i) => (
              <div key={i.to} className="group/row relative">
                <Link to={i.to} aria-current={activeTo === i.to ? 'page' : undefined} className={`${navLink} pr-9 ${activeTo === i.to ? navActive : ''}`} onClick={() => i.to === '/wiki' && setMainNav(false)}>
                  <i.icon className="size-[18px] text-slate-500 group-[.bg-brand-50]:text-brand-700" />
                  <span className="truncate">{i.label}</span>
                  {i.to === '/mitteilungen' && <AnnouncementBadge />}
                </Link>
                <PinButton pinned label={i.label} onClick={() => togglePin(i.to)} />
              </div>
            ))}
          </div>
          {areas.length > 0 && (
            <>
              <div className="mt-8 mb-1.5 px-3 text-xs font-medium text-slate-500">Bereiche</div>
              <div className="space-y-0.5">
                {areas.map((a) => (
                  <NavAreaBlock
                    key={a.label}
                    area={a}
                    open={expanded.includes(a.label)}
                    current={currentArea === a.label}
                    active={activeTo}
                    onToggle={() => toggleArea(a.label)}
                    pinned={pinned}
                    onPin={togglePin}
                    // A click on the wiki entry (also on the current page) shows the page tree again
                    onItemClick={(to) => to === '/wiki' && setMainNav(false)}
                  />
                ))}
              </div>
            </>
          )}
        </nav>
  );

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <Logo />
        <button className="btn-ghost size-9 px-0 md:hidden" onClick={() => setOpen(false)} aria-label="Menü schließen">
          <X className="size-5" />
        </button>
      </div>
      {showWikiNav ? (
        <div className="flex-1 overflow-y-auto px-3 py-4">
          <WikiNav current={wikiPageId} onBack={() => setMainNav(true)} />
        </div>
      ) : (
        areaNav
      )}
    </div>
  );

  return (
    <div className="min-h-screen md:pl-64">
      {/* Sidebar: fixed on desktop, a drawer on mobile */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-slate-200/80 bg-white md:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">{sidebar}</aside>
        </div>
      )}

      <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-white/80 px-4 backdrop-blur md:px-8">
        <button className="btn-ghost size-9 px-0 md:hidden" onClick={() => setOpen(true)} aria-label="Menü öffnen">
          <Menu className="size-5" />
        </button>
        {/* No breadcrumbs: areas are not pages of their own; the sidebar shows where you are */}
        <div className="ml-auto flex flex-1 justify-end md:justify-start">
          <SearchButton />
        </div>
        <NotificationBell />
        <Link
          to="/einstellungen"
          className={`btn-ghost size-9 px-0 ${inSettings ? 'text-brand-700' : ''}`}
          aria-label="Einstellungen"
          title="Einstellungen"
          aria-current={path === '/einstellungen' ? 'page' : undefined}
        >
          <Settings className="size-5" />
        </Link>
        <UserMenu onLogout={() => logout.mutate()} />
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 md:px-8">
        <SubscriptionBanner />
        {/* Settings pages are not in the sidebar; the way back leads to the overview */}
        {setting?.area.crumb && (
          <Link to="/einstellungen" className="-mt-2 mb-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800">
            <ChevronLeft className="size-4" />
            Einstellungen
          </Link>
        )}
        <PageTabs />
        <Outlet />
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 md:px-8">
        <SourceLink />
      </footer>
      <TooltipLayer />
      <WelcomeTour />
    </div>
  );
}
