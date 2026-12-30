/**
 * Public page of the kita (/hallo): a business card from the kita profile, without login, cookies or
 * third-party content (the map is only a link to OpenStreetMap). The kita decides what is shown.
 */
import { useQuery } from '@tanstack/react-query';
import { Clock, Globe, Mail, MapPin, Phone } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { api, call } from '../api';
import { SourceLink } from '../components/SourceLink';
import { Loading } from '../components/ui';

type Address = { street: string | null; postalCode: string | null; city: string | null };
const lines = (a: Address) => [a.street, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean) as string[];
const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const href = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url}`);

export function HelloPage() {
  const q = useQuery({ queryKey: ['kita', 'hello'], queryFn: () => call(api.kita.hello.$get()), retry: false });
  // open jobs (hiring area; if it is off, there is no link)
  const jobs = useQuery({ queryKey: ['hiring', 'public'], queryFn: () => call(api.hiring.public.postings.$get()), retry: false, enabled: !!q.data });
  const openJobs = jobs.data?.postings.length ?? 0;
  const d = q.data;

  useEffect(() => {
    if (d) document.title = d.name;
    // search engines only if the kita allows it (the server sends X-Robots-Tag as well)
    if (d?.indexed) return;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [d]);

  if (q.isPending) return <Loading />;
  if (!d)
    return (
      <div className="flex min-h-screen items-center justify-center p-4 text-center">
        <div>
          <p className="text-slate-600">Diese Seite gibt es nicht.</p>
          <a href="/" className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">Zur Anmeldung</a>
        </div>
      </div>
    );

  const address = d.address && lines(d.address);
  const mapQuery = d.address && [d.address.street, d.address.postalCode, d.address.city].filter(Boolean).join(', ');

  return (
    <div className="min-h-screen bg-page px-4 py-10">
      <main className="mx-auto max-w-xl">
        <header className="flex items-center gap-4">
          <img src={d.logoUrl ?? '/icon-192.png'} alt="" className="size-16 shrink-0 rounded-xl object-contain" />
          <h1 className="text-2xl font-semibold text-slate-900 text-balance">{d.name}</h1>
        </header>
        {d.greeting && <p className="mt-6 whitespace-pre-line text-[15px] leading-relaxed text-slate-700">{d.greeting}</p>}

        {(address?.length || d.openingHours || d.phone || d.email || d.website) && (
          <dl className="card mt-6 space-y-4">
            {address && address.length > 0 && (
              <Row icon={MapPin} label="Anschrift">
                {address.map((l) => <div key={l}>{l}</div>)}
                {mapQuery && (
                  <a className="mt-1 inline-block text-sm text-brand-700 hover:underline" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(mapQuery)}`} rel="noopener noreferrer">
                    Auf der Karte ansehen (OpenStreetMap)
                  </a>
                )}
              </Row>
            )}
            {d.openingHours && <Row icon={Clock} label="Öffnungszeiten">{d.openingHours}</Row>}
            {d.phone && <Row icon={Phone} label="Telefon"><a className="hover:underline" href={`tel:${d.phone.replace(/[^\d+]/g, '')}`}>{d.phone}</a></Row>}
            {d.email && <Row icon={Mail} label="E-Mail"><a className="hover:underline" href={`mailto:${d.email}`}>{d.email}</a></Row>}
            {d.website && <Row icon={Globe} label="Website"><a className="hover:underline" href={href(d.website)} rel="noopener noreferrer">{hostOf(d.website)}</a></Row>}
          </dl>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {d.applyOpen && <a href="/bewerbung" className="btn-primary">Um einen Platz bewerben</a>}
          {openJobs > 0 && <a href="/stellen" className="btn-secondary">Offene Stellen ({openJobs})</a>}
          <a href="/" className="btn-ghost">Anmelden für Familien und Team</a>
        </div>

        <footer className="mt-12 border-t border-slate-200 pt-6 text-sm text-slate-500">
          <h2 className="font-semibold text-slate-700">Impressum</h2>
          <p className="mt-2">
            {d.imprint.provider}
            {lines(d.imprint.address).map((l) => <span key={l}><br />{l}</span>)}
          </p>
          {d.imprint.legalNotice && <p className="mt-2 whitespace-pre-line">{d.imprint.legalNotice}</p>}
          {d.imprint.registerNumber && <p className="mt-2">Registernummer: {d.imprint.registerNumber}</p>}
          {(d.imprint.phone || d.imprint.email) && (
            <p className="mt-2">
              {d.imprint.phone && <>Telefon {d.imprint.phone}</>}
              {d.imprint.phone && d.imprint.email && <br />}
              {d.imprint.email && <>E-Mail {d.imprint.email}</>}
            </p>
          )}
          <h2 className="mt-5 font-semibold text-slate-700">Datenschutz</h2>
          <p className="mt-2">
            Diese Seite setzt keine Cookies und lädt keine Inhalte von Dritten.
            {d.privacyUrl && (
              <>
                {' '}
                <a className="text-brand-700 hover:underline" href={d.privacyUrl} rel="noopener noreferrer">Datenschutzerklärung</a>
              </>
            )}
          </p>
          <SourceLink className="mt-5" />
        </footer>
      </main>
    </div>
  );
}

function Row({ icon: Icon, label, children }: { icon: typeof MapPin; label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <Icon className="mt-0.5 size-[18px] shrink-0 text-slate-400" aria-hidden />
      <div className="min-w-0">
        <dt className="text-xs font-medium text-slate-500">{label}</dt>
        <dd className="text-slate-800">{children}</dd>
      </div>
    </div>
  );
}
