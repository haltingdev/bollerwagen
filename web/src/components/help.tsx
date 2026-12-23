/**
 * Help inside the interface (no help pages):
 * - TooltipLayer: one tooltip for all `title` attributes of the app. Appears on mouse hover (short delay), on
 *   keyboard focus at once, and on touch by a long press or by tapping a badge. New code just writes
 *   `title="…"`; icon buttons also get an `aria-label`.
 * - InfoHint: "?" next to a heading or field, opens a short explanation (click/tap, Esc closes).
 */
import { CircleHelp } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const GAP = 8;
const MARGIN = 8;

/** Fixed position above the anchor (or below, if there is no room above), kept within the window horizontally */
function place(anchor: DOMRect, box: { width: number; height: number }, prefer: 'top' | 'bottom' = 'top') {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const fitsTop = anchor.top - GAP - box.height >= MARGIN;
  const fitsBottom = anchor.bottom + GAP + box.height <= vh - MARGIN;
  const top = (prefer === 'top' ? fitsTop || !fitsBottom : !fitsBottom && fitsTop) ? anchor.top - GAP - box.height : anchor.bottom + GAP;
  const left = Math.min(Math.max(anchor.left + anchor.width / 2 - box.width / 2, MARGIN), vw - box.width - MARGIN);
  return { top: Math.max(top, MARGIN), left: Math.max(left, MARGIN) };
}

const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role="button"],[role="menuitem"],[tabindex]:not([tabindex="-1"])';

/** Element already has an accessible name (otherwise it takes the tooltip text as aria-label) */
function hasName(el: Element) {
  return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || (el.textContent ?? '').trim().length > 0;
}

/**
 * Include once in the layout. Listens on the document, reads `title` when showing and keeps it in `data-tip`
 * meanwhile (so that the browser shows no second tooltip); on hide `title` comes back, so that React can go on
 * managing the attribute.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    let current: HTMLElement | null = null;
    let timer: number | undefined;
    let pressTimer: number | undefined;
    let suppressClick = false;

    const restore = (el: HTMLElement) => {
      const t = el.getAttribute('data-tip');
      if (t !== null && !el.hasAttribute('title')) el.setAttribute('title', t);
      el.removeAttribute('data-tip');
      if (el.getAttribute('aria-describedby') === id) el.removeAttribute('aria-describedby');
    };
    const hide = () => {
      window.clearTimeout(timer);
      if (current) restore(current);
      current = null;
      setTip(null);
    };
    const show = (el: HTMLElement, delay: number) => {
      const text = el.getAttribute('title') ?? el.getAttribute('data-tip');
      if (!text?.trim()) return;
      if (current && current !== el) restore(current);
      window.clearTimeout(timer);
      current = el;
      el.setAttribute('data-tip', text);
      el.removeAttribute('title');
      if (!hasName(el)) el.setAttribute('aria-label', text);
      else if (el.getAttribute('aria-label') !== text && !el.hasAttribute('aria-describedby')) el.setAttribute('aria-describedby', id);
      timer = window.setTimeout(() => current === el && setTip({ text, rect: el.getBoundingClientRect() }), delay);
    };
    const target = (e: Event) => (e.target instanceof Element ? (e.target.closest('[title],[data-tip]') as HTMLElement | null) : null);

    const over = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const el = target(e);
      if (el && el !== current) show(el, 450);
      else if (!el && current) hide();
    };
    const focus = (e: FocusEvent) => {
      const el = target(e);
      if (el && (e.target as Element).matches(':focus-visible')) show(el, 0);
    };
    const blur = (e: FocusEvent) => current && e.target instanceof Node && current.contains(e.target) && hide();
    // Touch: badges (not clickable) show it on tap, buttons and links on a long press
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        hide();
        return;
      }
      const el = target(e);
      window.clearTimeout(pressTimer);
      if (!el) {
        hide();
        return;
      }
      if (!el.matches(INTERACTIVE) && !el.closest(INTERACTIVE)) {
        if (current === el) hide();
        else show(el, 0);
        return;
      }
      pressTimer = window.setTimeout(() => {
        suppressClick = true;
        show(el, 0);
      }, 500);
    };
    const up = () => window.clearTimeout(pressTimer);
    const click = (e: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && hide();

    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', blur);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', blur);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [id]);

  useLayoutEffect(() => {
    if (!tip || !boxRef.current) return setPos(null);
    setPos(place(tip.rect, boxRef.current.getBoundingClientRect()));
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={boxRef}
      id={id}
      role="tooltip"
      className="pointer-events-none fixed z-[60] max-w-72 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs leading-snug font-medium whitespace-pre-line text-white shadow-lg"
      style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
    >
      {tip.text}
    </div>
  );
}

/**
 * Short explanation of something that needs background knowledge. `label` names the topic for screen readers,
 * `children` is the text (one or two sentences, or a short list).
 */
export function InfoHint({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !btn.current || !box.current) return setPos(null);
    setPos(place(btn.current.getBoundingClientRect(), box.current.getBoundingClientRect(), 'bottom'));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !box.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      btn.current?.focus();
    };
    const away = () => setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full align-middle text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 aria-expanded:bg-brand-50 aria-expanded:text-brand-700 ${className}`}
        aria-label={`Hilfe: ${label}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <CircleHelp className="size-4" />
      </button>
      {open && (
        <div
          ref={box}
          id={id}
          role="dialog"
          aria-label={label}
          className="fixed z-50 w-[min(20rem,calc(100vw-1rem))] rounded-xl border border-slate-200 bg-white p-3.5 text-left text-sm leading-relaxed font-normal text-slate-600 shadow-lg [&_li]:mt-1 [&_strong]:font-medium [&_strong]:text-slate-800 [&_ul]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-4"
          style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
        >
          {children}
        </div>
      )}
    </>
  );
}
