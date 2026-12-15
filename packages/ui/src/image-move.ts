import { Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

const PICTURE = 'attachmentImage';

function pictureAt(state: EditorState): number | null {
  const { selection } = state;
  return selection instanceof NodeSelection && selection.node.type.name === PICTURE ? selection.from : null;
}

function alone(doc: PmNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  return $pos.parent.isTextblock && $pos.parent.childCount === 1;
}

function canTakeLine(doc: PmNode, at: number): boolean {
  const $at = doc.resolve(at);
  const paragraph = doc.type.schema.nodes.paragraph;
  return paragraph !== undefined && $at.parent.canReplaceWith($at.index(), $at.index(), paragraph);
}

export function removePicture(view: EditorView, pos: number): void {
  const { doc } = view.state;
  const $pos = doc.resolve(pos);
  const whole = alone(doc, pos) && $pos.node($pos.depth - 1).childCount > 1;
  view.dispatch(whole ? view.state.tr.delete($pos.before(), $pos.after()) : view.state.tr.delete(pos, pos + 1));
}

export function movePicture(view: EditorView, from: number, to: number): boolean {
  const { state } = view;
  const node = state.doc.nodeAt(from);
  const paragraph = state.schema.nodes.paragraph;
  if (node?.type.name !== PICTURE || paragraph === undefined || !canTakeLine(state.doc, to)) return false;
  const $from = state.doc.resolve(from);
  if (alone(state.doc, from) && (to === $from.before() || to === $from.after())) return true;

  const tr = state.tr.insert(to, paragraph.create(null, node));
  const start = tr.mapping.map(from);
  const $start = tr.doc.resolve(start);
  if (alone(tr.doc, start) && $start.node($start.depth - 1).childCount > 1) tr.delete($start.before(), $start.after());
  else tr.delete(start, start + 1);
  const at = tr.mapping.slice(1).map(to + 1);
  tr.setSelection(NodeSelection.create(tr.doc, at));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function boundaryAt(view: EditorView, x: number, y: number): number | null {
  const hit = view.posAtCoords({ left: x, top: y });
  if (hit === null) return null;
  const { doc } = view.state;
  const $hit = doc.resolve(hit.pos);
  let start: number;
  let end: number;
  if ($hit.parent.isTextblock && $hit.depth > 0) {
    start = $hit.before();
    end = $hit.after();
  } else {
    const inside = hit.inside >= 0 ? doc.nodeAt(hit.inside) : null;
    if (inside === null || !inside.isBlock) return canTakeLine(doc, hit.pos) ? hit.pos : null;
    start = hit.inside;
    end = hit.inside + inside.nodeSize;
  }
  const dom = view.nodeDOM(start);
  const box = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
  const above = box === null || y < box.top + box.height / 2;
  const to = above ? start : end;
  return canTakeLine(doc, to) ? to : null;
}

function scroller(from: HTMLElement): HTMLElement | null {
  for (let el = from.parentElement; el !== null; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

const EDGE_PX = 56;
const STEP_PX = 14;

const key = new PluginKey<number | null>('pictureMove');

function draggedPicture(view: EditorView): number | null {
  const dragging = view.dragging as (EditorView['dragging'] & { node?: NodeSelection }) | null;
  const slice = dragging?.slice;
  if (slice?.content.childCount !== 1 || slice.content.firstChild?.type.name !== PICTURE) return null;
  return dragging?.node?.node.type.name === PICTURE ? dragging.node.from : pictureAt(view.state);
}

function showBar(view: EditorView, at: number | null): void {
  if (key.getState(view.state) !== at) view.dispatch(view.state.tr.setMeta(key, at).setMeta('addToHistory', false));
}

export const PictureMove = Extension.create({
  name: 'pictureMove',

  addKeyboardShortcuts() {
    const step = (up: boolean) => (): boolean => {
      const { view } = this.editor;
      const from = pictureAt(view.state);
      if (from === null || !view.editable) return false;
      const $from = view.state.doc.resolve(from);
      if (!$from.parent.isTextblock) return false;
      if (!alone(view.state.doc, from)) return movePicture(view, from, up ? $from.before() : $from.after());
      const outer = $from.node($from.depth - 1);
      const index = $from.index($from.depth - 1);
      const next = outer.maybeChild(up ? index - 1 : index + 1);
      if (next === null) return true;
      return movePicture(view, from, up ? $from.before() - next.nodeSize : $from.after() + next.nodeSize);
    };
    return { 'Alt-ArrowUp': step(true), 'Alt-ArrowDown': step(false) };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<number | null>({
        key,
        state: {
          init: () => null,
          apply: (tr, was) => {
            const said = tr.getMeta(key) as number | null | undefined;
            if (said !== undefined) return said;
            return was === null ? null : tr.mapping.map(was);
          },
        },
        props: {
          attributes: (state): Record<string, string> => (key.getState(state) === null ? {} : { class: 'picture-moving' }),
          decorations: (state) => {
            const at = key.getState(state);
            if (at === null || at === undefined) return null;
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                at,
                () => {
                  const bar = document.createElement('div');
                  bar.className = 'picture-drop-bar';
                  bar.setAttribute('aria-hidden', 'true');
                  return bar;
                },
                { key: `bar-${String(at)}`, side: -1 },
              ),
            ]);
          },
          handleDOMEvents: {
            dragover: (view, event) => {
              if (draggedPicture(view) === null || !view.editable) return false;
              showBar(view, boundaryAt(view, event.clientX, event.clientY));
              const box = scroller(view.dom);
              if (box !== null) {
                const { top, bottom } = box.getBoundingClientRect();
                if (event.clientY < top + EDGE_PX) box.scrollTop -= STEP_PX;
                else if (event.clientY > bottom - EDGE_PX) box.scrollTop += STEP_PX;
              }
              return false;
            },
            dragleave: (view, event) => {
              const into = event.relatedTarget;
              if (into instanceof globalThis.Node && view.dom.contains(into)) return false;
              showBar(view, null);
              return false;
            },
            dragend: (view) => {
              showBar(view, null);
              return false;
            },
          },
          handleDrop: (view, event) => {
            const from = draggedPicture(view);
            if (from === null) return false;
            showBar(view, null);
            const to = boundaryAt(view, event.clientX, event.clientY);
            event.preventDefault();
            if (to === null || !view.editable) return true;
            movePicture(view, from, to);
            view.focus();
            return true;
          },
        },
      }),
    ];
  },
});
