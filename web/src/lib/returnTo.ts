/**
 * Return after signing in by email link: the link often opens a new tab and would otherwise lead to the
 * start page. Only known targets are remembered (consent for apps), for at most 30 minutes.
 */
const KEY = 'kita.returnTo';
const ALLOWED = ['/zugriff-erlauben?'];
const TTL_MS = 30 * 60_000;

export function rememberReturn(path: string) {
  if (!ALLOWED.some((p) => path.startsWith(p))) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    /* without storage it goes to the start page */
  }
}

export function takeReturn(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
    if (!raw) return null;
    const { path, at } = JSON.parse(raw) as { path: string; at: number };
    return Date.now() - at < TTL_MS && ALLOWED.some((p) => path.startsWith(p)) ? path : null;
  } catch {
    return null;
  }
}
