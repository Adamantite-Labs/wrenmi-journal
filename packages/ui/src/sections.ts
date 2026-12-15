import { Extension, type Editor } from '@tiptap/core';
import { isChangeOrigin } from '@tiptap/extension-collaboration';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { Node as PmNode } from '@tiptap/pm/model';

export const ANCHOR = /^[0-9a-f]{12}$/u;

export interface HereSection {
  readonly anchor: string | null;
  readonly level: number;
  readonly text: string;
  readonly pos: number;
}

export function newAnchor(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const anchorOf = (node: PmNode): string | null => {
  const anchor = node.attrs.anchor as unknown;
  return typeof anchor === 'string' && ANCHOR.test(anchor) ? anchor : null;
};

export function sectionsIn(doc: PmNode): HereSection[] {
  const found: HereSection[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true;
    found.push({
      anchor: anchorOf(node),
      level: Number(node.attrs.level) || 1,
      text: node.textContent.replace(/\s+/g, ' ').trim(),
      pos,
    });
    return false;
  });
  return found;
}

function unanchored(doc: PmNode): number[] {
  const seen = new Set<string>();
  const need: number[] = [];
  for (const section of sectionsIn(doc)) {
    if (section.anchor !== null && !seen.has(section.anchor)) seen.add(section.anchor);
    else need.push(section.pos);
  }
  return need;
}

const sectionsKey = new PluginKey('wrenmi-sections');

export const SectionAnchors = Extension.create({
  name: 'sectionAnchors',

  addGlobalAttributes() {
    return [
      {
        types: ['heading'],
        attributes: {
          anchor: {
            default: null,
            parseHTML: (element) => {
              const anchor = element.getAttribute('data-anchor') ?? '';
              return ANCHOR.test(anchor) ? anchor : null;
            },
            renderHTML: (attrs) => (typeof attrs.anchor === 'string' ? { 'data-anchor': attrs.anchor } : {}),
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: sectionsKey,
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((tr) => tr.docChanged && !isChangeOrigin(tr))) return null;
          const need = unanchored(state.doc);
          if (need.length === 0) return null;
          const tr = state.tr;
          for (const pos of need) tr.setNodeAttribute(pos, 'anchor', newAnchor());
          return tr.setMeta('addToHistory', false);
        },
      }),
    ];
  },
});

export function anchorHere(editor: Editor, index: number): string | null {
  const section = sectionsIn(editor.state.doc)[index];
  if (section === undefined) return null;
  if (section.anchor !== null && unanchored(editor.state.doc).every((pos) => pos !== section.pos)) return section.anchor;
  const anchor = newAnchor();
  editor.view.dispatch(editor.state.tr.setNodeAttribute(section.pos, 'anchor', anchor));
  return anchor;
}

export function sectionAtCursor(editor: Editor): { readonly index: number; readonly section: HereSection } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name !== 'heading') continue;
    const pos = $from.before(depth);
    const all = sectionsIn(editor.state.doc);
    const index = all.findIndex((one) => one.pos === pos);
    return index === -1 ? null : { index, section: all[index]! };
  }
  return null;
}

export const SECTION_FLASH_MS = 1_800;

export function goToSection(editor: Editor, anchor: string): boolean {
  const section = sectionsIn(editor.state.doc).find((one) => one.anchor === anchor);
  if (section === undefined) return false;
  editor.commands.setTextSelection(section.pos + 1);
  editor.view.focus();
  const dom = editor.view.nodeDOM(section.pos);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView?.({ block: 'center' });
    dom.classList.remove('revealed');
    void dom.offsetWidth;
    dom.classList.add('revealed');
    setTimeout(() => dom.classList.remove('revealed'), SECTION_FLASH_MS);
  }
  return true;
}

const FILE_GLOW_MS = 2_100;

export function goToFile(editor: Editor, blobId: string): boolean {
  let at: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (at !== null) return false;
    if (node.type.name !== 'wrenmiLink' && node.attrs['blobId'] === blobId) {
      at = pos;
      return false;
    }
    return true;
  });
  if (at === null) return false;
  editor.commands.setNodeSelection(at);
  const dom = editor.view.nodeDOM(at);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView?.({ block: 'center' });
    dom.classList.remove('file-attention');
    void dom.offsetWidth;
    dom.classList.add('file-attention');
    dom.dataset['testid'] = 'link-arrived';
    setTimeout(() => {
      dom.classList.remove('file-attention');
      delete dom.dataset['testid'];
    }, FILE_GLOW_MS);
  }
  return true;
}

let wantsSection: { readonly docId: string; readonly anchor: string } | null = null;
const SECTION_EVENT = 'wrenmi:section';

export function requestSection(docId: string, anchor: string): void {
  wantsSection = { docId, anchor };
  window.dispatchEvent(new CustomEvent(SECTION_EVENT, { detail: docId }));
}

export function takeSection(docId: string): string | null {
  if (wantsSection?.docId !== docId) return null;
  const { anchor } = wantsSection;
  wantsSection = null;
  return anchor;
}

export function onSectionRequests(docId: string, go: () => void): () => void {
  const listen = (event: Event) => {
    if ((event as CustomEvent<string>).detail === docId) go();
  };
  window.addEventListener(SECTION_EVENT, listen);
  return () => window.removeEventListener(SECTION_EVENT, listen);
}
