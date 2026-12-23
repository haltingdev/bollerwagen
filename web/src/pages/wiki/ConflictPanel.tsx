/** Comparing two texts, and the choice when somebody else saved in between */
import { useEffect, useMemo, useRef } from 'react';
import { relTime } from '../../lib/notifications';
import { diffLines } from './markdown';
import type { WikiPage } from './queries';

export function ConflictPanel({ conflict, body, keepLabel, onKeep, onDiscard }: { conflict: WikiPage; body: string; keepLabel: string; onKeep: () => void; onDiscard: () => void }) {
  // whoever writes further down would not notice it above the text
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="card mb-6 scroll-mt-20 border-warning-line">
      <h2 ref={heading} tabIndex={-1} className="section-title mb-1 scroll-mt-24 outline-none">Inzwischen geändert</h2>
      <p className="mb-4 text-sm text-slate-600">
        {conflict.updatedByName ?? 'Jemand'} hat die Seite {relTime(conflict.updatedAt)} gespeichert (Version {conflict.version}). Unten: was deine Fassung gegenüber dieser Version ändert.
      </p>
      <Diff from={conflict.body} to={body} />
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={onKeep}>{keepLabel}</button>
        <button type="button" className="btn-ghost" onClick={onDiscard}>Meine Änderungen verwerfen</button>
      </div>
    </section>
  );
}

export function Diff({ from, to }: { from: string; to: string }) {
  const lines = useMemo(() => diffLines(from, to), [from, to]);
  if (!lines.some((l) => l.kind !== 'same')) return <p className="text-sm text-slate-500">Keine Unterschiede im Text.</p>;
  return (
    <pre className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200 bg-slate-50 py-2 font-mono text-xs leading-relaxed">
      {lines.map((l, i) => (
        <div key={i} className={`px-3 whitespace-pre-wrap ${l.kind === 'add' ? 'bg-success-soft text-success-strong' : l.kind === 'del' ? 'bg-danger-soft text-danger-strong line-through decoration-rose-300' : 'text-slate-600'}`}>
          <span className="mr-2 inline-block w-3 text-slate-400 select-none">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
          {l.text || ' '}
        </div>
      ))}
    </pre>
  );
}
