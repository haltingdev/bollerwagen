import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, call } from '../api';
import { ErrorText, Loading } from '../components/ui';
import { Shell } from './LoginPage';

/**
 * Redeem an invitation (/registrieren?token=…): from the invitation email (account exists, set a password) or
 * through an invitation link (enter name and email, the link holds the role). Signed in afterwards.
 */
export function RegisterPage() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const info = useQuery({ queryKey: ['invitation', token], queryFn: () => call(api.auth.invitation.$get({ query: { token } })), enabled: !!token, retry: false });
  const [name, setName] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const register = useMutation({
    mutationFn: () => {
      if (password !== repeat) throw new Error('Die Passwörter stimmen nicht überein');
      const n = (name ?? info.data?.name ?? '').trim();
      return call(api.auth.register.$post({ json: { token, name: n, password, ...(info.data?.kind === 'link' ? { email } : {}) } }));
    },
    // reload: router and user start clean with the new session
    onSuccess: () => window.location.replace('/'),
  });

  if (token && info.isPending) return <Loading />;
  if (!token || info.error || !info.data)
    return (
      <Shell title="Einladung" hint={null}>
        <p className="text-sm text-slate-600">
          {token ? (info.error instanceof Error ? info.error.message : 'Diese Einladung ist ungültig.') : 'Der Link ist unvollständig. Bitte öffne den Link aus der E-Mail.'}
        </p>
        <a href="/" className="btn-secondary w-full">
          Zur Anmeldung
        </a>
      </Shell>
    );

  const d = info.data;
  return (
    <Shell title="Willkommen" hint={null}>
      <p className="text-sm text-slate-600">
        {d.kind === 'account'
          ? 'Für dich wurde ein Konto angelegt. Leg jetzt dein Passwort fest – danach bist du angemeldet.'
          : `Du wurdest eingeladen${d.roleLabel ? ` (als ${d.roleLabel})` : ''}. Leg dein Konto an – danach bist du angemeldet.`}
      </p>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          register.mutate();
        }}
      >
        <div>
          <label className="label" htmlFor="name">Dein Name</label>
          <input id="name" className="input h-10" autoComplete="name" required value={name ?? d.name ?? ''} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="email">E-Mail</label>
          {d.kind === 'account' ? (
            <input id="email" className="input h-10 bg-slate-50 text-slate-600" type="email" autoComplete="username" readOnly value={d.email ?? ''} />
          ) : (
            <input id="email" className="input h-10" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
          {d.kind === 'account' && <p className="mt-1 text-xs text-slate-500">Mit dieser Adresse meldest du dich künftig an.</p>}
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
        <button className="btn-primary h-10 w-full" disabled={register.isPending}>
          {register.isPending ? 'Wird angelegt …' : d.kind === 'account' ? 'Passwort festlegen' : 'Konto anlegen'}
        </button>
        <ErrorText error={register.error} />
      </form>
    </Shell>
  );
}
