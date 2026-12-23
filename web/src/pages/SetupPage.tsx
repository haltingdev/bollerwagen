import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, call } from '../api';
import { ErrorText, Loading } from '../components/ui';
import { Shell } from './LoginPage';

/**
 * First setup of a new kita, through a setup link (/einrichtung?token=…).
 * Whoever opens it creates the first account and becomes the board. Then it goes on signed in.
 */
export function SetupPage() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [kitaName, setKitaName] = useState('');
  const status = useQuery({ queryKey: ['setup', token], queryFn: () => call(api.setup.$get({ query: token ? { token } : {} })) });
  // prefilled by the server (only with a valid link)
  const prefill = status.data && 'prefill' in status.data ? status.data.prefill : null;
  useEffect(() => {
    if (!prefill) return;
    setName((v) => v || prefill.name || '');
    setEmail((v) => v || prefill.email || '');
    setKitaName((v) => v || prefill.kitaName || '');
  }, [prefill]);
  const setup = useMutation({
    mutationFn: () => {
      if (password !== repeat) throw new Error('Die Passwörter stimmen nicht überein');
      return call(api.setup.$post({ json: { token, name, email, password, ...(kitaName.trim() ? { kitaName: kitaName.trim() } : {}) } }));
    },
    // reload: router and user start clean with the new session,
    // then on to the setup wizard (profile, areas, groups, import, invitations)
    onSuccess: () => window.location.replace('/einrichten'),
  });

  if (status.isPending) return <Loading />;
  if (!status.data?.open || !token)
    return (
      <Shell title="Einrichtung" hint={null}>
        <p className="text-sm text-slate-600">
          {token ? 'Diese Kita ist bereits eingerichtet.' : 'Der Einrichtungslink ist unvollständig. Bitte öffne den Link aus der E-Mail.'}
        </p>
        <a href="/" className="btn-secondary w-full">
          Zur Anmeldung
        </a>
      </Shell>
    );

  return (
    <Shell title="Willkommen" hint={null}>
      <p className="text-sm text-slate-600">
        Leg das erste Konto an. Du wirst damit Vorstand und kannst danach weitere Personen einladen und die Kita einrichten.
      </p>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setup.mutate();
        }}
      >
        {prefill?.kitaName && (
          <div>
            <label className="label" htmlFor="kitaName">Name der Kita</label>
            <input id="kitaName" className="input h-10" required value={kitaName} onChange={(e) => setKitaName(e.target.value)} />
            <p className="mt-1 text-xs text-slate-500">Später unter Einstellungen → Kita-Profil änderbar.</p>
          </div>
        )}
        <div>
          <label className="label" htmlFor="name">Dein Name</label>
          <input id="name" className="input h-10" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="email">E-Mail</label>
          <input id="email" className="input h-10" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="password">Passwort</label>
          <input id="password" className="input h-10" type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">Mindestens 10 Zeichen.</p>
        </div>
        <div>
          <label className="label" htmlFor="repeat">Passwort wiederholen</label>
          <input id="repeat" className="input h-10" type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </div>
        <button className="btn-primary h-10 w-full" disabled={setup.isPending}>
          {setup.isPending ? 'Wird eingerichtet …' : 'Konto anlegen'}
        </button>
        <ErrorText error={setup.error} />
      </form>
    </Shell>
  );
}
