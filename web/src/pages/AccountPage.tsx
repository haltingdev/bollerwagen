import { ApiTokensCard, ConnectedAppsCard } from '../components/ApiTokensCard';
import { CalendarFeedCard } from '../components/CalendarFeedCard';
import { TargetDocumentsCard } from '../components/TargetDocuments';
import { useOwnActions, useOwnProfile } from './mine';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call } from '../api';
import { Avatar, CardHeader, ErrorText, PageHeader, Pill } from '../components/ui';
import { can, useUser } from '../lib/auth';

export function AccountPage() {
  const user = useUser();
  const queryClient = useQueryClient();
  // right after signing in with a link or code from a mail the server asks for no current password
  const withoutCurrent = user.passwordWithoutCurrent === true;
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [repeat, setRepeat] = useState('');
  const [endOtherAccess, setEndOtherAccess] = useState(false);
  const change = useMutation({
    mutationFn: async () => {
      if (newPassword !== repeat) throw new Error('Die neuen Passwörter stimmen nicht überein');
      return call(api.auth.password.$put({ json: withoutCurrent ? { newPassword, endOtherAccess } : { currentPassword, newPassword, endOtherAccess } }));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      setCurrent('');
      setNew('');
      setRepeat('');
      setEndOtherAccess(false);
    },
  });

  return (
    <>
      <PageHeader title="Mein Konto" description="Deine Kontaktdaten, dein Kalender-Abo, Zugangsschlüssel und dein Passwort." />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="card">
          <div className="flex items-center gap-4">
            <Avatar name={user.name} />
            <div>
              <div className="font-display text-lg font-semibold text-slate-900">{user.name}</div>
              <div className="text-sm text-slate-500">{user.email}</div>
            </div>
          </div>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="eyebrow mb-2">Rollen</div>
            <div className="flex flex-wrap gap-1.5">
              {user.roles.length ? user.roles.map((r) => <Pill key={r} className="bg-brand-50 text-brand-700 capitalize">{r}</Pill>) : '–'}
            </div>
          </div>
        </div>
        <ContactCard />
        <div className="md:col-span-2 empty:hidden">
          <TargetDocumentsCard
            target={{ personId: user.id }}
            canUpload={can(user, 'documents.upload', 'documents.personnel')}
            hideWhenEmpty
            description="Deine Unterlagen bei der Kita (z. B. Arbeitsvertrag, Fortbildungsnachweise). Nur du und wer Personalunterlagen verwaltet (standardmäßig der Vorstand) sehen sie; verschlüsselt gespeichert."
          />
        </div>
        <div className="md:col-span-2">
          <CalendarFeedCard />
        </div>
        <div className="md:col-span-2">
          <ApiTokensCard />
        </div>
        <div className="md:col-span-2 empty:hidden">
          <ConnectedAppsCard />
        </div>
        <form
          className="card space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate();
          }}
        >
          <CardHeader
            title={withoutCurrent ? 'Passwort festlegen' : 'Passwort ändern'}
            description={
              withoutCurrent
                ? 'Du hast dich gerade mit einem Link oder Code aus der E-Mail angemeldet. Deshalb kannst du jetzt ein Passwort festlegen, ohne das bisherige zu kennen.'
                : 'Passwort vergessen oder noch keins? Melde dich ab und mit einem Anmeldelink per E-Mail wieder an, dann kannst du hier eins festlegen.'
            }
          />
          {!withoutCurrent && (
            <div>
              <label className="label">Aktuelles Passwort</label>
              <input className="input" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrent(e.target.value)} />
            </div>
          )}
          <div>
            <label className="label">Neues Passwort (mind. 10 Zeichen)</label>
            <input className="input" type="password" autoComplete="new-password" minLength={10} required value={newPassword} onChange={(e) => setNew(e.target.value)} />
          </div>
          <div>
            <label className="label">Neues Passwort wiederholen</label>
            <input className="input" type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={endOtherAccess} onChange={(e) => setEndOtherAccess(e.target.checked)} />
            <span>
              Auch Zugangsschlüssel, verbundene Programme und das Kalender-Abo beenden
              <span className="block text-slate-500">Sie funktionieren ohne Passwort und bleiben sonst bestehen. Sinnvoll, wenn jemand anderes Zugriff auf dein Konto gehabt haben könnte.</span>
            </span>
          </label>
          <button className="btn-primary" disabled={change.isPending}>Speichern</button>
          {change.isSuccess && (
            <p className="text-sm text-success">
              Passwort geändert. Andere Sitzungen wurden abgemeldet.
              {change.data.endedOtherAccess > 0 && ' Zugangsschlüssel, verbundene Programme und Kalender-Abo sind beendet.'}
            </p>
          )}
          <ErrorText error={change.error} />
        </form>
      </div>
    </>
  );
}

/** Own contact details; the team and the own family see them */
function ContactCard() {
  const profile = useOwnProfile();
  if (!profile.data) return <div className="card"><ErrorText error={profile.error} /></div>;
  return <ContactForm key={profile.data.id} initial={profile.data} />;
}

function ContactForm({ initial }: { initial: { phone: string | null; street: string | null; postalCode: string | null; city: string | null } }) {
  const { profile } = useOwnActions();
  const [v, setV] = useState({ phone: initial.phone ?? '', street: initial.street ?? '', postalCode: initial.postalCode ?? '', city: initial.city ?? '' });
  return (
    <form className="card space-y-3" onSubmit={(e) => { e.preventDefault(); profile.mutate(v); }}>
      <CardHeader title="Kontaktdaten" description="Sichtbar für das Team und deine Familie." />
      <div>
        <label className="label" htmlFor="me-phone">Telefon</label>
        <input id="me-phone" className="input" type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />
      </div>
      <div>
        <label className="label" htmlFor="me-street">Straße</label>
        <input id="me-street" className="input" value={v.street} onChange={(e) => setV({ ...v, street: e.target.value })} />
      </div>
      <div className="grid grid-cols-[8rem_1fr] gap-2">
        <div><label className="label" htmlFor="me-plz">PLZ</label><input id="me-plz" className="input" value={v.postalCode} onChange={(e) => setV({ ...v, postalCode: e.target.value })} /></div>
        <div><label className="label" htmlFor="me-city">Ort</label><input id="me-city" className="input" value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} /></div>
      </div>
      <button className="btn-primary" disabled={profile.isPending}>Speichern</button>
      {profile.isSuccess && <p className="text-sm text-success">Gespeichert.</p>}
      <ErrorText error={profile.error} />
    </form>
  );
}
