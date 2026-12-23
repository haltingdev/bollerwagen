import { CalendarClock, CalendarHeart, HandHeart, SquareCheckBig, UserPlus, Lock, PartyPopper, Sun, type LucideIcon } from 'lucide-react';
import type { CalendarItem } from '../../api';

/** Display per kind, same colours as in the other areas */
export const KIND: Record<CalendarItem['kind'], { label: string; icon: LucideIcon; bar: string; dot: string }> = {
  termin: { label: 'Termine', icon: CalendarHeart, bar: 'bg-brand-100 text-brand-900 border-brand-300', dot: 'bg-brand-500' },
  elterndienst: { label: 'Familiendienste', icon: HandHeart, bar: 'bg-orange-100 text-orange-900 border-orange-300', dot: 'bg-orange-500' },
  hospitation: { label: 'Hospitationen', icon: UserPlus, bar: 'bg-rose-100 text-rose-900 border-rose-300', dot: 'bg-rose-500' },
  aufgabe: { label: 'Meine Aufgaben', icon: SquareCheckBig, bar: 'bg-lime-100 text-lime-900 border-lime-300', dot: 'bg-lime-500' },
  dienst: { label: 'Meine Dienste', icon: CalendarClock, bar: 'bg-slate-100 text-slate-800 border-slate-300', dot: 'bg-slate-500' },
  urlaub: { label: 'Abwesenheit', icon: Sun, bar: 'bg-emerald-100 text-emerald-900 border-emerald-300', dot: 'bg-emerald-500' },
  schliesszeit: { label: 'Schließzeiten', icon: Lock, bar: 'bg-sky-100 text-sky-900 border-sky-300', dot: 'bg-sky-500' },
  feiertag: { label: 'Feiertage', icon: PartyPopper, bar: 'bg-violet-100 text-violet-900 border-violet-300', dot: 'bg-violet-500' },
};

export const KIND_ORDER = Object.keys(KIND) as CalendarItem['kind'][];
