import { Extension, InputRule, Mark, Node, markInputRule, markPasteRule, mergeAttributes, nodeInputRule } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { MarkdownTables } from './table.js';

import { ReactNodeViewRenderer } from '@tiptap/react';
import type { KeptReason } from '@wrenmi/api-contract';

import { WikiChip } from './link-suggest.js';
import { MATH_EXTENSIONS } from './math.js';
import { NoteRef } from './note-ref.js';

const HIGHLIGHT_TYPED = /(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))$/;
const HIGHLIGHT_PASTED = /(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))/g;

export const HIGHLIGHT_COLOURS = [
  { id: 'yellow', name: 'Yellow' },
  { id: 'green', name: 'Green' },
  { id: 'blue', name: 'Blue' },
  { id: 'pink', name: 'Pink' },
  { id: 'orange', name: 'Orange' },
] as const;
export type HighlightColour = (typeof HIGHLIGHT_COLOURS)[number]['id'];

const colourOf = (value: unknown): HighlightColour | null =>
  HIGHLIGHT_COLOURS.some((one) => one.id === value) && value !== 'yellow' ? (value as HighlightColour) : null;

export const Highlight = Mark.create({
  name: 'highlight',
  addAttributes() {
    return {
      colour: {
        default: null,
        parseHTML: (element: HTMLElement) => colourOf(element.getAttribute('data-colour')),
        renderHTML: (attributes: { colour?: unknown }) => {
          const colour = colourOf(attributes.colour);
          return colour === null ? {} : { 'data-colour': colour };
        },
      },
    };
  },
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: ({ HTMLAttributes }) => ['mark', mergeAttributes(HTMLAttributes), 0],
  addInputRules() {
    return [markInputRule({ find: HIGHLIGHT_TYPED, type: this.type })];
  },
  addPasteRules() {
    return [markPasteRule({ find: HIGHLIGHT_PASTED, type: this.type })];
  },
});

const KEPT_LABELS: Readonly<Record<KeptReason, string>> = {
  html: 'HTML',
  math: 'Maths',
  footnote: 'Footnote',
  reference: 'Reference link',
  plugin: 'Plugin block',
  comment: 'Comment',
  image: 'Picture',
  link: 'Link',
  table: 'Table',
  list: 'List',
  other: 'Markdown',
};

function keptLabel(reason: unknown): string {
  const label = typeof reason === 'string' ? KEPT_LABELS[reason as KeptReason] : undefined;
  return `Kept as written · ${label ?? KEPT_LABELS.other}`;
}

export const KeptAsWritten = Node.create({
  name: 'keptAsWritten',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,

  addAttributes() {
    return {
      reason: {
        default: 'other',
        parseHTML: (element) => element.getAttribute('data-kept'),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'pre[data-kept]', preserveWhitespace: 'full' }];
  },

  renderHTML({ node }) {
    return [
      'pre',
      { class: 'kept', 'data-kept': node.attrs.reason as string, 'data-label': keptLabel(node.attrs.reason) },
      ['code', 0],
    ];
  },
});

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block*',
  defining: true,

  addAttributes() {
    return {
      kind: { default: 'note', parseHTML: (element) => element.getAttribute('data-callout') },
      title: { default: null, parseHTML: (element) => element.getAttribute('data-title') },
      fold: { default: null, parseHTML: (element) => element.getAttribute('data-fold') },
    };
  },

  parseHTML() {
    return [{ tag: 'aside[data-callout]' }];
  },

  renderHTML({ node }) {
    const kind = typeof node.attrs.kind === 'string' ? node.attrs.kind : 'note';
    const title = typeof node.attrs.title === 'string' ? node.attrs.title : kind.charAt(0).toUpperCase() + kind.slice(1);
    return ['aside', { class: 'callout', 'data-callout': kind.toLowerCase(), 'data-label': title }, 0];
  },
});

export const WikiLink = Node.create({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      target: { default: '' },
      heading: { default: null },
      label: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wiki-link]' }];
  },

  renderHTML({ node }) {
    const target = String(node.attrs.target ?? '');
    const shown = typeof node.attrs.label === 'string' ? node.attrs.label : target;
    return ['span', { class: 'wiki-link', 'data-wiki-link': target }, shown];
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /\[\[([^[\]|#\n]+)(?:#([^[\]|\n]+))?(?:\|([^[\]\n]+))?\]\]$/,
        type: this.type,
        getAttributes: (match) => ({ target: match[1]?.trim() ?? '', heading: match[2] ?? null, label: match[3] ?? null }),
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(WikiChip);
  },

  renderText({ node }) {
    const heading = typeof node.attrs.heading === 'string' ? `#${node.attrs.heading}` : '';
    const label = typeof node.attrs.label === 'string' ? `|${node.attrs.label}` : '';
    return `[[${String(node.attrs.target ?? '')}${heading}${label}]]`;
  },
});

const alignAttribute = {
  align: {
    default: null,
    parseHTML: (element: HTMLElement) => {
      const value = element.getAttribute('data-align');
      return value === 'left' || value === 'center' || value === 'right' ? value : null;
    },
    renderHTML: (attributes: Record<string, unknown>) =>
      typeof attributes.align === 'string' ? { 'data-align': attributes.align } : {},
  },
};

const OneParagraphCell = TableCell.extend({
  content: 'paragraph',
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute };
  },
});

const OneParagraphHeader = TableHeader.extend({
  content: 'paragraph',
  addAttributes() {
    return { ...this.parent?.(), ...alignAttribute };
  },
});

const PlainTable = Table.extend({
  renderHTML({ HTMLAttributes }) {
    return ['table', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), ['tbody', 0]];
  },
}).configure({ resizable: false });

export const TaskFromBullet = Extension.create({
  name: 'taskFromBullet',
  priority: 1000,
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX])\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          const depth = $from.depth;
          if (depth < 2) return null;
          const item = $from.node(depth - 1);
          const list = $from.node(depth - 2);
          if (item.type.name !== 'listItem' || list.type.name !== 'bulletList') return null;
          if (list.childCount !== 1 || item.childCount !== 1) return null;
          const { schema } = state;
          const taskList = schema.nodes['taskList'];
          const taskItem = schema.nodes['taskItem'];
          const paragraph = schema.nodes['paragraph'];
          if (taskList === undefined || taskItem === undefined || paragraph === undefined) return null;
          const rest = $from.parent.content.cut(range.to - $from.start());
          const task = taskList.create(null, taskItem.create({ checked: match[1] !== ' ' }, paragraph.create(null, rest)));
          const at = $from.before(depth - 2);
          chain()
            .command(({ tr }) => {
              tr.replaceWith(at, at + list.nodeSize, task);
              return true;
            })
            .setTextSelection(at + 3)
            .run();
          return undefined;
        },
      }),
    ];
  },
});

const TickableTaskItem = TaskItem.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      'Mod-Enter': () =>
        this.editor.commands.command(({ tr, state, dispatch }) => {
          const { $from } = state.selection;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            const node = $from.node(depth);
            if (node.type.name !== this.name) continue;
            dispatch?.(tr.setNodeMarkup($from.before(depth), undefined, { ...node.attrs, checked: node.attrs.checked !== true }));
            return true;
          }
          return false;
        }),
    };
  },
});

export const DIALECT_EXTENSIONS = [
  TaskFromBullet,
  Highlight,
  KeptAsWritten,
  Callout,
  WikiLink,
  TaskList,
  TickableTaskItem.configure({ nested: true }),
  PlainTable,
  TableRow,
  OneParagraphHeader,
  OneParagraphCell,
  MarkdownTables,
  ...MATH_EXTENSIONS,
  NoteRef,
];
