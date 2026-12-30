import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, MailCheck } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, call } from '../api';
import { SourceLink } from '../components/SourceLink';
import { ErrorText, Loading } from '../components/ui';
import { loginCodeFrom, loginPathFrom, useDevMails } from '../lib/devMailbox';
import { takeReturn } from '../lib/returnTo';
import { useKitaLogo, useKitaName } from '../lib/kita';

export function Shell({ children, title = 'Anmelden', hint = <ApplyHint /> }: { children: ReactNode; title?: string; hint?: ReactNode }) {
  const kitaName = useKitaName();
  const logo = useKitaLogo();
  return (
    <div className="min-h-screen px-4 py-10 sm:py-24">
      <div className="mx-auto w-full max-w-sm">
        {/* the same header as the public pages (PublicShell): the kita first, then what the page is */}
        <header className="mb-6 flex items-center gap-3">
          <img src={logo ?? '/icon-192.png'} alt="" className="size-12 rounded-xl object-contain" />
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-500">{kitaName}</div>
            <h1 className="text-2xl font-semibold">{title}</h1>
          </div>
        </header>
        <div className="card space-y-5 p-6">{children}</div>
        {hint}
        <SourceLink className="mt-8" />
      </div>
    </div>
  );
}

/** Hint for families without a place (only while the form is open) and a link to the public page, if turned on */
function ApplyHint() {
  const form = useQuery({ queryKey: ['admissions', 'form'], queryFn: () => call(api.admissions.public.form.$get()), staleTime: 5 * 60_000 });
  const kita = useQuery({ queryKey: ['kita', 'public'], queryFn: () => call(api.kita.public.$get()), staleTime: 5 * 60_000 });
  const hello = kita.data?.hello;
  if (!form.data?.open && !hello) return null;
  return (
    <div className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-500">
      {form.data?.open && (
        <a href="/bewerbung" className="hover:text-brand-700">
          Ihr sucht einen Platz? <span className="font-medium text-brand-700">Jetzt bewerben →</span>
        </a>
      )}
      {hello && <a href="/hallo" className="hover:text-brand-700">Über uns und Kontakt</a>}
    </div>
  );
}

export function LoginPage() {
  const qc = useQueryClient();
  // default: sign in by email link (suits guardians without a password)
  const [mode, setMode] = useState<'link' | 'password'>('link');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => call(api.auth.login.$post({ json: { email, password } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  const link = useMutation({ mutationFn: () => call(api.auth.link.$post({ json: { email } })) });

  if (link.isSuccess)
    return (
      <Shell>
        <div className="space-y-3 rounded-xl bg-brand-50 p-4 text-sm text-brand-900">
          <MailCheck className="size-6 text-brand-700" />
          <p>
            Wenn es zu <strong>{email}</strong> ein Konto gibt, haben wir dir eine E-Mail mit Anmeldecode und Link geschickt. Beides ist 15 Minuten gültig.
          </p>
          <p className="text-brand-800/80">Schau auch im Spam-Ordner nach.</p>
        </div>
        <CodeForm email={email} />
        <DevLoginHint email={email} />
        <button className="btn-ghost w-full" onClick={() => link.reset()}>
          Andere E-Mail-Adresse
        </button>
      </Shell>
    );

  return (
    <Shell>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === 'link') link.mutate();
          else login.mutate();
        }}
      >
        <div>
          <label className="label" htmlFor="email">E-Mail</label>
          <input id="email" className="input h-10" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {mode === 'password' && (
          <div>
            <label className="label" htmlFor="password">Passwort</label>
            <input id="password" className="input h-10" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        <button className="btn-primary h-10 w-full" disabled={login.isPending || link.isPending}>
          {mode === 'link' ? (link.isPending ? 'Wird gesendet …' : 'Code per E-Mail senden') : login.isPending ? 'Anmelden …' : 'Anmelden'}
        </button>
        <button
          type="button"
          className="btn-ghost w-full text-slate-500"
          onClick={() => {
            setMode(mode === 'link' ? 'password' : 'link');
            login.reset();
            link.reset();
          }}
        >
          <KeyRound className="size-4" />
          {mode === 'link' ? 'Mit Passwort anmelden' : 'Stattdessen Code per E-Mail'}
        </button>
        <ErrorText error={login.error ?? link.error} />
      </form>
    </Shell>
  );
}

/**
 * Enter the code from the email. autocomplete="one-time-code" lets Safari (iOS/macOS) offer the code from
 * Mail right above the keyboard; with six digits the form submits itself.
 */
function CodeForm({ email }: { email: string }) {
  const [code, setCode] = useState('');
  const verify = useMutation({
    mutationFn: (value: string) => call(api.auth.link.code.$post({ json: { email, code: value } })),
    // as with the link: reload, so that everything starts clean with the new session
    onSuccess: () => window.location.replace(takeReturn() ?? '/'),
  });
  const submit = (value: string) => {
    if (value.length === 6 && !verify.isPending && !verify.isSuccess) verify.mutate(value);
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit(code);
      }}
    >
      <div>
        <label className="label" htmlFor="code">Code aus der E-Mail</label>
        <input
          id="code"
          name="code"
          className="input h-12 text-center font-mono text-2xl tracking-[0.4em]"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          placeholder="••••••"
          required
          autoFocus
          value={code}
          onChange={(e) => {
            const value = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(value);
            if (verify.isError) verify.reset();
            submit(value);
          }}
        />
      </div>
      <button className="btn-primary h-10 w-full" disabled={code.length !== 6 || verify.isPending || verify.isSuccess}>
        {verify.isPending || verify.isSuccess ? 'Anmelden …' : 'Anmelden'}
      </button>
      <ErrorText error={verify.error} />
    </form>
  );
}

/**
 * Redeems exactly once per token, however often the page is mounted (StrictMode, router).
 * The link is valid only once; a second call would fail.
 */
const redemptions = new Map<string, Promise<unknown>>();
function redeemOnce(token: string): Promise<unknown> {
  if (!token) return Promise.reject(new Error('Der Link ist unvollständig. Bitte öffne den Link aus der E-Mail.'));
  if (!redemptions.has(token)) redemptions.set(token, call(api.auth.link.verify.$post({ json: { token } })));
  return redemptions.get(token)!;
}

/** Target of the link from the email: /login/link?token=… */
export function LinkLoginPage() {
  const qc = useQueryClient();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    redeemOnce(token).then(
      async () => {
        // reload the page: router, user and all data start clean with the new session
        window.location.replace(takeReturn() ?? '/');
        await qc.invalidateQueries({ queryKey: ['me'] });
      },
      (e) => active && setError(e),
    );
    return () => {
      active = false;
    };
  }, [token, qc]);

  return (
    <Shell>
      {error ? (
        <>
          <ErrorText error={error} />
          <a href="/" className="btn-secondary w-full">
            Neuen Link anfordern
          </a>
        </>
      ) : (
        <Loading />
      )}
    </Shell>
  );
}

/** Development only (no SMTP): open the sign-in link straight from the development mailbox */
function DevLoginHint({ email }: { email: string }) {
  const mails = useDevMails(email.trim().toLowerCase());
  if (!mails.data) return null;
  const link = mails.data.map((m) => loginPathFrom(m.text)).find(Boolean);
  const code = mails.data.map((m) => loginCodeFrom(m.text)).find(Boolean);
  return (
    <div className="rounded-xl border border-dashed border-warning-line bg-warning-soft p-3 text-sm text-warning-strong">
      <p className="font-semibold">Entwicklung</p>
      <p className="mb-2 text-xs">Es ist kein SMTP konfiguriert – die Mail liegt im lokalen Entwicklungs-Postfach.</p>
      {code && (
        <p className="mb-2 text-xs">
          Code: <span className="font-mono font-semibold">{code}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {link && (
          <a href={link} className="btn-primary h-8">
            Link direkt öffnen
          </a>
        )}
        <a href="/dev/postfach" className="btn-secondary h-8">
          Entwicklungs-Postfach
        </a>
      </div>
    </div>
  );
}
