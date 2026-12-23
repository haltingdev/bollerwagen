/**
 * Layout of the overview: which tile is in which zone and what is hidden.
 * Stored per browser and account in localStorage (like calendar filters and sidebar).
 */
import { useCallback, useState } from 'react';

/** Zones of the overview: top and bottom full width (two-column grid), in between two columns (3:2) */
export const ZONES = ['top', 'main', 'side', 'bottom'] as const;
export type Zone = (typeof ZONES)[number];

export interface DashboardLayout {
  zones: Record<Zone, string[]>;
  hidden: string[];
}

const KEY = (userId: number | string) => `kita.uebersicht.layout.${userId}`;

export function emptyLayout(): DashboardLayout {
  return { zones: { top: [], main: [], side: [], bottom: [] }, hidden: [] };
}

/**
 * Matches a stored layout with the default: unknown tiles are dropped, new ones (new permissions, new tiles)
 * go to their default place.
 */
function merge(stored: DashboardLayout | null, defaults: DashboardLayout): DashboardLayout {
  if (!stored) return defaults;
  const known = new Set(ZONES.flatMap((z) => defaults.zones[z]));
  const out = emptyLayout();
  const placed = new Set<string>();
  for (const z of ZONES)
    for (const id of stored.zones?.[z] ?? [])
      if (known.has(id) && !placed.has(id)) {
        out.zones[z].push(id);
        placed.add(id);
      }
  out.hidden = (stored.hidden ?? []).filter((id) => known.has(id));
  for (const z of ZONES) for (const id of defaults.zones[z]) if (!placed.has(id)) out.zones[z].push(id);
  return out;
}

function read(userId: number | string): DashboardLayout | null {
  try {
    const raw = localStorage.getItem(KEY(userId));
    return raw ? (JSON.parse(raw) as DashboardLayout) : null;
  } catch {
    return null;
  }
}

function write(userId: number | string, layout: DashboardLayout | null) {
  try {
    if (layout) localStorage.setItem(KEY(userId), JSON.stringify(layout));
    else localStorage.removeItem(KEY(userId));
  } catch {
    /* e.g. private mode */
  }
}

/** Where a tile is */
export function locate(l: DashboardLayout, id: string): { zone: Zone; index: number } | null {
  for (const zone of ZONES) {
    const index = l.zones[zone].indexOf(id);
    if (index >= 0) return { zone, index };
  }
  return null;
}

/** Moves a tile to position `index` in `zone` (the index refers to the list without the tile) */
export function moveTo(l: DashboardLayout, id: string, zone: Zone, index: number): DashboardLayout {
  const zones = Object.fromEntries(ZONES.map((z) => [z, l.zones[z].filter((x) => x !== id)])) as Record<Zone, string[]>;
  const list = zones[zone];
  list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
  return { ...l, zones };
}

/**
 * One step up/down within the visible tiles; at the edge of a zone into the next one
 * (top ↔ main column ↔ bottom; the side column borders on top and bottom, too).
 */
export function step(l: DashboardLayout, id: string, dir: -1 | 1, visible: (id: string) => boolean): DashboardLayout {
  const at = locate(l, id);
  if (!at) return l;
  const list = l.zones[at.zone];
  // next visible neighbour in this zone
  let j = at.index + dir;
  while (j >= 0 && j < list.length && !visible(list[j]!)) j += dir;
  if (j >= 0 && j < list.length) return moveTo(l, id, at.zone, j);
  // change of zone
  const next: Zone | null =
    dir === -1 ? (at.zone === 'main' || at.zone === 'side' ? 'top' : at.zone === 'bottom' ? 'main' : null) : at.zone === 'top' ? 'main' : at.zone === 'main' || at.zone === 'side' ? 'bottom' : null;
  if (!next) return l;
  return moveTo(l, id, next, dir === -1 ? l.zones[next].length : 0);
}

/** Switches between main and side column (at the same height, as far as possible) */
export function swapColumn(l: DashboardLayout, id: string): DashboardLayout {
  const at = locate(l, id);
  if (!at || (at.zone !== 'main' && at.zone !== 'side')) return l;
  return moveTo(l, id, at.zone === 'main' ? 'side' : 'main', at.index);
}

export function useDashboardLayout(userId: number | string, defaults: DashboardLayout) {
  const [stored, setStored] = useState<DashboardLayout | null>(() => read(userId));
  const layout = merge(stored, defaults);
  const update = useCallback(
    (fn: (l: DashboardLayout) => DashboardLayout) => {
      setStored((prev) => {
        const next = fn(merge(prev, defaults));
        write(userId, next);
        return next;
      });
    },
    // defaults only change with permissions, so the serialized value is enough as a key
    [userId, JSON.stringify(defaults)],
  );
  const reset = useCallback(() => {
    write(userId, null);
    setStored(null);
  }, [userId]);
  return { layout, update, reset, customized: stored !== null };
}
