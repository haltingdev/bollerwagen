import { Link } from '@tanstack/react-router';
import { BellRing, Check, Info } from 'lucide-react';
import type { AttentionItem } from '../api';
import { useAttention, useAttentionAction } from '../lib/attention';
import { ErrorText } from './ui';

const TONE: Record<AttentionItem['tone'], { box: string; Icon: typeof BellRing }> = {
  warning: { box: 'tone-warning', Icon: BellRing },
  info: { box: 'tone-info', Icon: Info },
};

/**
 * Banner with things to do now (e.g. confirm a helper, acknowledge an announcement).
 * Without `items` it loads everything for the person from the shared attention list; `filter` limits it to one
 * area (e.g. only `source === 'duties'` on the duties page). Items with the same title are merged into one box.
 * Without items nothing is shown.
 */
export function AttentionBanner({ items, filter, className = 'mb-8' }: { items?: AttentionItem[]; filter?: (i: AttentionItem) => boolean; className?: string }) {
  const q = useAttention(!items);
  const action = useAttentionAction();
  const all = (items ?? q.data ?? []).filter((i) => !filter || filter(i));
  if (all.length === 0) return null;

  const groups = new Map<string, AttentionItem[]>();
  for (const i of all) groups.set(`${i.tone}|${i.title}`, [...(groups.get(`${i.tone}|${i.title}`) ?? []), i]);
  return (
    <div className={`space-y-3 ${className}`}>
      {[...groups.values()].map((group) => {
        const { tone, title } = group[0]!;
        const { box, Icon } = TONE[tone];
        return (
          <section key={`${tone}|${title}`} className={`${box} rounded-xl px-4 py-3`} aria-label={title}>
            <div className="mb-2 flex items-center gap-2 font-semibold">
              <Icon className="size-4" />
              {title}
              {group.length > 1 && <span className="font-normal opacity-80">({group.length})</span>}
            </div>
            <ul className="space-y-2">
              {group.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                  <span className="min-w-0 flex-1">{i.link ? <Link to={i.link} className="hover:underline">{i.text ?? 'Ansehen'}</Link> : i.text}</span>
                  {i.action && (
                    <button className="btn-primary h-8" disabled={action.isPending} onClick={() => action.mutate(i)}>
                      <Check className="size-4" />
                      {i.action.label}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <ErrorText error={action.error} />
    </div>
  );
}
