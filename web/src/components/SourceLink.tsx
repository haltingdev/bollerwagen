import { useSourceUrl } from '../lib/kita';

/** Link to the source of the running version, on every page: the AGPL gives everyone who uses the app a right to it. With it the notices of the libraries. */
export function SourceLink({ className = '' }: { className?: string }) {
  const url = useSourceUrl();
  if (!url) return null;
  return (
    <p className={`text-xs text-slate-500 ${className}`}>
      Bollerwagen ist freie Software.{' '}
      <a className="underline hover:text-slate-800" href={url} target="_blank" rel="noopener noreferrer">
        Quellcode
      </a>
      {' · '}
      <a className="underline hover:text-slate-800" href="/licences.txt" target="_blank">
        Lizenzen der Bibliotheken
      </a>
    </p>
  );
}
