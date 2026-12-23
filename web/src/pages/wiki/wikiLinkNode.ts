/**
 * `[[…]]` links in the rich editor: one inline element each, shown as a chip with the title the reader would see, and
 * written back to Markdown exactly as they were.
 */
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import { InputRule } from '@milkdown/kit/prose/inputrules';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $inputRule, $node, $prose, $remark, $view } from '@milkdown/kit/utils';

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

const LINK = /\[\[([^[\]\n]+?)\]\]/g;

function split(text: string): MdNode[] | null {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) });
    out.push({ type: 'wikiLink', value: m[1]!.trim() });
    last = m.index + m[0].length;
  }
  if (!out.length) return null;
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

function transform(node: MdNode) {
  node.children = node.children?.flatMap((child) => {
    const parts = child.type === 'text' ? split(child.value ?? '') : null;
    if (!parts) transform(child);
    return parts ?? [child];
  });
}

function remarkWikiLink(this: { data: () => object }) {
  const data = this.data() as { toMarkdownExtensions?: unknown[] };
  (data.toMarkdownExtensions ??= []).push({
    handlers: {
      // a bar inside a table would start the next cell
      wikiLink: (node: MdNode, _parent: unknown, state: { stack: string[] }) =>
        `[[${state.stack.includes('tableCell') ? node.value!.replace(/\|/g, '\\|') : node.value}]]`,
    },
  });
  return (tree: MdNode) => transform(tree);
}

/** Lines of a table: `[[page|text]]` gets the backslash that Markdown wants there, otherwise the cell ends at the bar */
export const escapeTableLinks = (md: string) =>
  md.replace(/^[ \t]*\|.*$/gm, (line) => line.replace(/\[\[([^[\]|\\]+)\|([^[\]|]+)\]\]/g, '[[$1\\|$2]]'));

const wikiLinkRemark = $remark('wikiLink', () => remarkWikiLink as never);

const wikiLinkNode = $node('wiki_link', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: { target: { default: '' } },
  parseDOM: [{ tag: 'span[data-wiki-target]', getAttrs: (dom) => ({ target: (dom as HTMLElement).getAttribute('data-wiki-target') ?? '' }) }],
  toDOM: (node) => ['span', { 'data-wiki-target': node.attrs.target as string }, `[[${node.attrs.target as string}]]`],
  parseMarkdown: {
    match: (n) => n.type === 'wikiLink',
    runner: (state, n, type) => {
      state.addNode(type, { target: n.value as string });
    },
  },
  toMarkdown: {
    match: (n) => n.type.name === 'wiki_link',
    runner: (state, n) => {
      state.addNode('wikiLink', undefined, n.attrs.target as string);
    },
  },
}));

/** `[[text]]` typed out in full becomes a link at once */
const typed = $inputRule(
  () => new InputRule(/\[\[([^[\]\n]+?)\]\]$/, (state, match, start, end) => state.tr.replaceWith(start, end, state.schema.nodes.wiki_link!.create({ target: match[1]!.trim() }))),
);

export interface ChipLabel {
  text: string;
  missing: boolean;
}

/** `label` gives the title for a chip, `onBrackets` runs after somebody typed `[[` */
export function wikiLinks(label: (target: string) => Promise<ChipLabel | null>, onBrackets: (view: EditorView) => void): MilkdownPlugin[] {
  const chip = $view(wikiLinkNode, () => (node) => {
    const target = node.attrs.target as string;
    const dom = document.createElement('span');
    dom.className = 'wiki-chip';
    dom.dataset.wikiTarget = target;
    dom.contentEditable = 'false';
    dom.textContent = target.split('|')[1] ?? target;
    void label(target).then((l) => {
      if (!l) return;
      dom.textContent = l.text;
      dom.classList.toggle('is-missing', l.missing);
    });
    return { dom, ignoreMutation: () => true };
  });
  // looks at the text, not at keys: it also works on a phone, with autocorrect and other input methods
  const trigger = $prose(
    () =>
      new Plugin({
        key: new PluginKey('wikiLinkTrigger'),
        view: () => ({
          update(view, prev) {
            if (prev.doc.eq(view.state.doc) || !view.state.selection.empty) return;
            const before = (s: typeof prev) => s.doc.textBetween(Math.max(0, s.selection.from - 2), s.selection.from, '\n', '\n');
            // only while typing forward: deleting back to the brackets does not open it again
            if (before(view.state) === '[[' && view.state.doc.content.size > prev.doc.content.size) setTimeout(() => onBrackets(view));
          },
        }),
      }),
  );
  return [wikiLinkRemark, wikiLinkNode, chip, typed, trigger].flat();
}
