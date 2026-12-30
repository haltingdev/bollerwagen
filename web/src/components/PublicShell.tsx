import type { ReactNode } from 'react';
import { useKitaLogo, useKitaName } from '../lib/kita';
import { SourceLink } from './SourceLink';

/** Frame for public pages (without login): application, status, open jobs */
export function PublicShell({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  const name = useKitaName();
  const logo = useKitaLogo();
  return (
    <div className="min-h-screen bg-page px-4 py-10">
      <div className="mx-auto max-w-2xl">
        <header className="mb-6 flex items-center gap-3">
          <img src={logo ?? '/icon-192.png'} alt="" className="size-12 rounded-xl object-contain" />
          <div>
            <div className="text-sm font-medium text-slate-500">{name}</div>
            <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
          </div>
        </header>
        {intro && <div className="mb-6 text-[15px] text-slate-600">{intro}</div>}
        {children}
        <SourceLink className="mt-10" />
      </div>
    </div>
  );
}
