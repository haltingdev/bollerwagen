/**
 * Rich editor of the wiki (Milkdown Crepe): writing looks like the page. Markdown stays the stored format; blocks nobody
 * touched keep their exact text, so versions and comparisons stay small. Loaded only when somebody edits.
 *
 * Only the parts of Crepe that are needed: the full `Crepe` brings a code editor and formulas along even if they are off.
 */
import { CrepeBuilder } from '@milkdown/crepe/builder';
import { blockEdit } from '@milkdown/crepe/feature/block-edit';
import { cursor } from '@milkdown/crepe/feature/cursor';
import { linkTooltip } from '@milkdown/crepe/feature/link-tooltip';
import { listItem } from '@milkdown/crepe/feature/list-item';
import { placeholder } from '@milkdown/crepe/feature/placeholder';
import { table } from '@milkdown/crepe/feature/table';
import { toolbar } from '@milkdown/crepe/feature/toolbar';
import { commandsCtx, editorViewCtx } from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/kit/ctx';
import { uploadConfig } from '@milkdown/kit/plugin/upload';
import { clearTextInCurrentBlockCommand } from '@milkdown/kit/preset/commonmark';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { api, call } from '../../api';
import { ErrorText, Loading } from '../../components/ui';
import { fetchRecords, RECORD_LABELS, reference, refKey, type LinkRecord } from './references';
import { useWikiTree, type WikiTreePage } from './queries';
import './richEditor.css';
import { escapeTableLinks, wikiLinks, type ChipLabel } from './wikiLinkNode';

export interface RichHandle {
  getMarkdown: () => string;
  setMarkdown: (md: string) => void;
  focus: () => void;
  insertImage: (image: WikiImage) => void;
  openLinks: () => void;
}

export interface WikiImage {
  src: string;
  alt: string;
}

const LOCALE = {
  'common.confirm': 'Übernehmen',
  'format.bold': 'Fett',
  'format.italic': 'Kursiv',
  'format.strikethrough': 'Durchgestrichen',
  'format.inlineCode': 'Code im Text',
  'format.link': 'Link',
  'block.paragraph': 'Absatz',
  'block.heading1': 'Überschrift 1',
  'block.heading2': 'Überschrift',
  'block.heading3': 'Kleine Überschrift',
  'block.heading4': 'Überschrift 4',
  'block.heading5': 'Überschrift 5',
  'block.heading6': 'Überschrift 6',
  'block.quote': 'Zitat / Hinweis',
  'block.divider': 'Trennlinie',
  'block.bulletList': 'Aufzählung',
  'block.orderedList': 'Nummerierte Liste',
  'block.taskList': 'Checkliste',
  'block.table': 'Tabelle',
  'block.codeBlock': 'Codeblock',
  'slashMenu.textGroup': 'Text',
  'slashMenu.listGroup': 'Listen',
  'slashMenu.advancedGroup': 'Mehr',
  'slashMenu.componentGroup': 'Bausteine',
  'slashMenu.text': 'Text',
  'slashMenu.bulletList': 'Aufzählung',
  'slashMenu.orderedList': 'Nummerierte Liste',
  'slashMenu.taskList': 'Checkliste',
  'slashMenu.codeBlock': 'Codeblock',
  'blockHandle.add': 'Block hinzufügen',
  'link.placeholder': 'Link einfügen',
  'link.copy': 'Link kopieren',
  'link.edit': 'Link bearbeiten',
  'link.remove': 'Link entfernen',
  'code.noLanguage': 'Text',
  'table.addRow': 'Zeile hinzufügen',
  'table.addColumn': 'Spalte hinzufügen',
  'table.deleteRow': 'Zeile löschen',
  'table.deleteColumn': 'Spalte löschen',
  'table.alignLeft': 'Linksbündig',
  'table.alignCenter': 'Zentriert',
  'table.alignRight': 'Rechtsbündig',
};
const HINT = 'Schreiben, „/“ für Bausteine, „[[“ für Verweise';

/** Lucide's „link“ and „image-plus“; the menu takes its icons as text */
const icon = (paths: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true" style="fill:none">${paths}</svg>`;
const LINK_ICON = icon('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>');
const IMAGE_ICON = icon('<path d="M16 5h6M19 2v6M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/><circle cx="9" cy="9" r="2"/>');

/** Titles for the chips; requests for records are collected for a moment */
class Labels {
  pages: WikiTreePage[] | undefined;
  private known = new Map<string, LinkRecord>();
  private waiting = new Map<string, ((found: Map<string, LinkRecord> | null) => void)[]>();

  remember(key: string, record: LinkRecord) {
    this.known.set(key, record);
  }

  async get(target: string): Promise<ChipLabel | null> {
    const [to = '', own] = target.split('|').map((s) => s.trim());
    const ref = reference(to);
    if (!ref) {
      const page = this.pages?.find((p) => p.title.toLowerCase() === to.toLowerCase());
      return this.pages ? { text: own || page?.title || to, missing: !page } : null;
    }
    if (ref.kind === 'wiki') {
      const page = this.pages?.find((p) => p.id === ref.id);
      return this.pages ? { text: own || page?.title || 'Seite', missing: !page } : null;
    }
    const key = refKey(ref);
    if (!this.known.has(key)) {
      const found = await new Promise<Map<string, LinkRecord> | null>((done) => {
        if (!this.waiting.size) setTimeout(() => void this.load(), 30);
        this.waiting.set(key, [...(this.waiting.get(key) ?? []), done]);
      });
      if (!found) return null;
    }
    const record = this.known.get(key);
    return { text: own || record?.title || RECORD_LABELS[ref.kind]!, missing: !record };
  }

  private async load() {
    const batch = this.waiting;
    this.waiting = new Map();
    // offline: the chips keep showing the link as it is written
    const found = await fetchRecords([...batch.keys()].slice(0, 500)).catch(() => null);
    found?.forEach((record, key) => this.known.set(key, record));
    batch.forEach((all) => all.forEach((done) => done(found)));
  }
}

interface Picking {
  left: number;
  top: number;
  brackets: boolean;
}

export default function RichEditor({
  initial,
  onChange,
  onReady,
  onSave,
  onImageFile,
  onChooseImage,
  point,
}: {
  /** the text at the start; later changes come through the handle */
  initial: string;
  onChange: () => void;
  onReady: (handle: RichHandle) => void;
  onSave: () => void;
  /** uploads a pasted or dropped image; without it, images are refused */
  onImageFile?: (file: File) => Promise<WikiImage | null>;
  /** „Bild“ in the menu */
  onChooseImage?: () => void;
  /** where the page was clicked, relative to the text: the cursor goes there */
  point?: { x: number; y: number };
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const tree = useWikiTree();
  const [labels] = useState(() => new Labels());
  labels.pages = tree.data?.pages;
  const [picking, setPicking] = useState<Picking | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [ready, setReady] = useState(false);
  // the editor is created once and calls what the component currently has
  const now = useRef({ onChange, onReady, onImageFile, onChooseImage });
  now.current = { onChange, onReady, onImageFile, onChooseImage };

  // chips need the titles of the pages, so the tree comes first
  const pagesKnown = !!tree.data || tree.isError;
  useEffect(() => {
    if (!pagesKnown) return;
    let gone = false;
    const root = document.createElement('div');
    host.current!.append(root);
    const pick = (v: EditorView, brackets = false) => {
      if (gone) return;
      const at = v.coordsAtPos(v.state.selection.from);
      const box = host.current!.getBoundingClientRect();
      setPicking({ left: Math.max(0, Math.min(at.left - box.left, box.width - 320)), top: at.bottom - box.top + 6, brackets });
    };
    const fromMenu = (run: (v: EditorView) => void) => (ctx: Ctx) => {
      ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
      const v = ctx.get(editorViewCtx);
      setTimeout(() => run(v));
    };
    const crepe = new CrepeBuilder({ root, defaultValue: escapeTableLinks(initial), preserveSource: true, ariaLabel: 'Inhalt', locale: LOCALE })
      .addFeature(cursor)
      .addFeature(listItem)
      .addFeature(linkTooltip)
      .addFeature(toolbar)
      .addFeature(table)
      .addFeature(placeholder, { text: HINT, mode: 'block' })
      .addFeature(blockEdit, {
        // two sizes, as the page shows them; others in existing texts stay
        textGroup: { h1: null, h4: null, h5: null, h6: null },
        buildMenu: (builder) => {
          const group = builder.addGroup('wiki', 'Verweise und Bilder').addItem('wiki-link', { label: 'Seite, Aufgabe, Termin, Dokument', icon: LINK_ICON, onRun: fromMenu((v) => pick(v)) });
          if (now.current.onChooseImage) group.addItem('wiki-image', { label: 'Bild hochladen', icon: IMAGE_ICON, onRun: fromMenu(() => now.current.onChooseImage?.()) });
        },
      });
    crepe.editor
      .config((ctx) =>
        ctx.update(uploadConfig.key, (prev) => ({
          ...prev,
          uploader: async (files, schema) => {
            const images = [...files].filter((f) => f.type.startsWith('image/'));
            const done = await Promise.all(images.map((f) => now.current.onImageFile?.(f) ?? null));
            return done.flatMap((image) => (image ? [schema.nodes.image!.create(image)] : []));
          },
        })),
      )
      .use(wikiLinks((target) => labels.get(target), (v) => pick(v, true)));
    crepe.on((l) => l.markdownUpdated(() => !gone && now.current.onChange()));

    const created = crepe.create();
    created.then(
      () => {
        if (gone) return;
        const v = crepe.editor.ctx.get(editorViewCtx);
        view.current = v;
        setReady(true);
        now.current.onReady({
          getMarkdown: () => crepe.getMarkdown(),
          setMarkdown: (md) => void crepe.setMarkdown(escapeTableLinks(md)),
          focus: () => v.focus(),
          insertImage: (image) => {
            v.dispatch(v.state.tr.replaceSelectionWith(v.state.schema.nodes.image!.create(image), false).scrollIntoView());
            v.focus();
          },
          openLinks: () => pick(v),
        });
        if (point) {
          const box = v.dom.getBoundingClientRect();
          const hit = v.posAtCoords({ left: box.left + point.x, top: box.top + point.y });
          v.dispatch(v.state.tr.setSelection(hit ? TextSelection.near(v.state.doc.resolve(hit.pos)) : TextSelection.atEnd(v.state.doc)));
          v.focus();
        }
      },
      (e: unknown) => !gone && setError(e),
    );
    return () => {
      gone = true;
      view.current = null;
      root.hidden = true;
      void created.then(() => crepe.destroy()).catch(() => undefined).finally(() => root.remove());
    };
    // created once per mount: `initial` and `point` are only the start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagesKnown]);

  function insertLink(target: string, brackets: boolean) {
    const v = view.current;
    if (!v) return;
    let tr = v.state.tr;
    const at = v.state.selection.from;
    if (brackets && v.state.doc.textBetween(Math.max(0, at - 2), at, '\n', '\n') === '[[') tr = tr.delete(at - 2, at);
    v.dispatch(tr.replaceSelectionWith(v.state.schema.nodes.wiki_link!.create({ target }), false).insertText(' ').scrollIntoView());
  }

  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          onSave();
        }
      }}
    >
      {error ? <ErrorText error={error} /> : !ready && <Loading />}
      <div ref={host} className="wiki-rich" />
      {picking && (
        <LinkPicker
          at={picking}
          pages={tree.data?.pages ?? []}
          onClose={(focus) => {
            setPicking(null);
            if (focus) view.current?.focus();
          }}
          onPick={(target, record) => {
            if (record) labels.remember(target, record);
            insertLink(target, picking.brackets);
            setPicking(null);
            view.current?.focus();
          }}
        />
      )}
    </div>
  );
}

interface Choice {
  target: string;
  title: string;
  meta: string;
  record?: LinkRecord;
}

/** Search for what to link to. Arrows move, Enter takes, Escape closes and leaves the text as it was typed. */
function LinkPicker({ at, pages, onPick, onClose }: { at: Picking; pages: WikiTreePage[]; onPick: (target: string, record?: LinkRecord) => void; onClose: (focus: boolean) => void }) {
  const id = useId();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);
  const found = useQuery({ queryKey: ['search', term], queryFn: () => call(api.search.$get({ query: { q: term } })), enabled: term.length >= 2, placeholderData: (prev) => prev });

  const typed = q.trim();
  const needle = typed.toLowerCase();
  const own: Choice[] = pages.filter((p) => p.title.toLowerCase().includes(needle)).slice(0, 5).map((p) => ({ target: `wiki:${p.id}`, title: p.title, meta: 'Wiki-Seite' }));
  const others: Choice[] = (typed.length >= 2 ? (found.data ?? []) : []).flatMap((g) => {
    const seen = new Set(own.map((c) => c.target));
    if (g.kind !== 'wiki' && !RECORD_LABELS[g.kind]) return [];
    return g.hits
      .map((h): Choice => ({ target: `${g.kind}:${h.id}`, title: h.title, meta: [RECORD_LABELS[g.kind] ?? 'Wiki-Seite', g.kind === 'wiki' ? null : h.subtitle].filter(Boolean).join(' · '), ...(g.kind === 'wiki' ? {} : { record: h }) }))
      .filter((c) => !seen.has(c.target));
  });
  // links work before the page exists; the reader then sees that it is still missing, or creates it
  const fresh: Choice[] = typed && !/[[\]|]/.test(typed) && !pages.some((p) => p.title.toLowerCase() === needle) ? [{ target: typed, title: typed, meta: 'Neue Seite mit diesem Titel' }] : [];
  const choices = [...own, ...others, ...fresh];
  const current = Math.min(active, choices.length - 1);
  const take = (c: Choice | undefined) => c && onPick(c.target, c.record);

  return (
    <div
      className="absolute z-30 w-80 max-w-full rounded-xl border border-slate-200 bg-white p-2 shadow-lg"
      style={{ left: at.left, top: at.top }}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onClose(false)}
    >
      <input
        className="input h-8"
        autoFocus
        type="search"
        role="combobox"
        aria-label="Verweisen auf"
        aria-expanded
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={choices.length ? `${id}-${current}` : undefined}
        autoComplete="off"
        placeholder="Seite, Aufgabe, Termin, Dokument"
        maxLength={100}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          if (!step && e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          if (step && choices.length) setActive((current + step + choices.length) % choices.length);
          else if (e.key === 'Enter') take(choices[current]);
          else if (e.key === 'Escape') onClose(true);
        }}
      />
      <ul id={id} role="listbox" aria-label="Treffer" className="mt-1 max-h-64 overflow-y-auto">
        {choices.map((c, i) => (
          <li
            key={c.target}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === current}
            className={`cursor-pointer rounded-md px-2 py-1.5 ${i === current ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
            onMouseDown={(e) => {
              e.preventDefault();
              take(c);
            }}
          >
            <span className="block truncate text-sm text-slate-800">{c.title}</span>
            <span className="block truncate text-xs text-slate-500">{c.meta}</span>
          </li>
        ))}
      </ul>
      {!choices.length && <p className="px-2 py-2 text-xs text-slate-500">Tippen, um zu suchen.</p>}
    </div>
  );
}
