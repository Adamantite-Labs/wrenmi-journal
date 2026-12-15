import { describe, expect, it } from 'vitest';

import {
  buildTree,
  defaultSelection,
  entryKey,
  estimate,
  newestOf,
  notebookKey,
  notebookState,
  picturesInOrder,
  requestOf,
  type Preview,
  type ReviewNode,
} from './import-selection.js';

const id = (n: number): string => n.toString(16).padStart(2, '0').repeat(16);
const A = id(0xa1);
const B = id(0xa2);
const C = id(0xa3);

function preview(over: Partial<Preview> = {}): Preview {
  return {
    reviewId: 'ee'.repeat(16),
    fields: [],
    tags: [],
    notebooks: [
      { id: A, title: 'A', parentId: null },
      { id: B, title: 'B', parentId: A },
    ],
    entries: [
      { id: id(1), title: 'one', notebookId: B, byteLength: 1_000, alreadyHere: false, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
      { id: id(2), title: 'two', notebookId: A, byteLength: 1_000, alreadyHere: true, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
    ],
    attachments: [],
    room: { usedBytes: 0, ceilingBytes: 100_000, regionBytes: 125_000, rotationBytes: 38_750, notebookBytes: 500 },
    ...over,
  };
}

const notebookNode = (tree: readonly ReviewNode[], title: string): ReviewNode & { kind: 'notebook' } => {
  for (const node of tree) {
    if (node.kind !== 'notebook') continue;
    if (node.notebook.title === title) return node;
    const found = notebookNode(node.children, title);
    if (found !== undefined) return found;
  }
  return undefined as never;
};

describe('the tree a review draws', () => {
  it('draws a notebook whose parent is missing, or in a cycle, at the top', () => {
    const tree = buildTree(
      preview({
        notebooks: [
          { id: A, title: 'Orphan', parentId: 'ff'.repeat(16) },
          { id: B, title: 'Loop B', parentId: C },
          { id: C, title: 'Loop C', parentId: B },
        ],
        entries: [],
      }),
    );
    expect(tree.map((n) => (n.kind === 'notebook' ? n.notebook.title : ''))).toEqual(['Orphan', 'Loop B', 'Loop C']);
  });

  it('lets a notebook empty in the file be chosen itself, and derives the rest', () => {
    const tree = buildTree(preview({ entries: [] }));
    expect(notebookNode(tree, 'B').leaves).toEqual([notebookKey(B)]);
    expect(notebookNode(tree, 'A').leaves).toEqual([notebookKey(A), notebookKey(B)]);
  });

  it('offers no notebook whose entries are all here already: a re-run leaves no empty copy', () => {
    const p = preview({
      notebooks: [
        { id: A, title: 'A', parentId: null },
        { id: B, title: 'B', parentId: A },
        { id: C, title: 'Empty', parentId: A },
      ],
      entries: [{ id: id(2), title: 'two', notebookId: B, byteLength: 1, alreadyHere: true, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false }],
    });
    const tree = buildTree(p);
    expect(notebookNode(tree, 'B').leaves).toEqual([]);
    expect(notebookNode(tree, 'A').leaves).toEqual([notebookKey(C)]);
    expect(requestOf(p, defaultSelection(tree), new Set()).notebooks).toEqual([C]);
  });

  it('never counts an entry already here as something to choose', () => {
    const tree = buildTree(preview());
    const a = notebookNode(tree, 'A');
    expect(a.leaves).toEqual([entryKey(id(1))]);
    const chosen = defaultSelection(tree);
    expect(notebookState(a, chosen)).toBe('all');
  });
});

describe('what a choice costs', () => {
  it('counts the notebooks made, their ancestors and the dated one', () => {
    const p = preview();
    const cost = estimate(p, new Set([entryKey(id(1))]), new Set());
    expect(cost.notebookCount).toBe(2);
    expect(cost.entryBytes).toBe(1_000 + 3 * 500);
  });

  it('never counts a picture already here, and sends none that are not new', () => {
    const p = preview({
      attachments: [
        { id: 'c1'.repeat(16), mediaType: 'image/jpeg', byteLength: 9_000, state: 'already-here', entries: [id(1)], fills: false },
        { id: 'c2'.repeat(16), mediaType: 'image/jpeg', byteLength: 4_000, state: 'new', entries: [id(1)], fills: false },
      ],
    });
    const everything = new Set(['c1'.repeat(16), 'c2'.repeat(16)]);
    const cost = estimate(p, new Set([entryKey(id(1))]), everything);
    expect(cost.pictureBytes).toBe(4_000);
    expect(requestOf(p, new Set([entryKey(id(1))]), everything).attachments).toEqual(['c2'.repeat(16)]);
  });

  it('says a choice that is over the room does not fit, and by the room it has', () => {
    const p = preview({ room: { ...preview().room, usedBytes: 99_000 } });
    const cost = estimate(p, new Set([entryKey(id(1))]), new Set());
    expect(cost.roomBytes).toBe(1_000);
    expect(cost.fits).toBe(false);
  });

  it('says when this import is what crosses the rotation limit, and not when it was crossed already', () => {
    const big = preview({ room: { ...preview().room, rotationBytes: 1_000 } });
    expect(estimate(big, new Set([entryKey(id(1))]), new Set()).losesRotation).toBe(true);
    const already = preview({ room: { ...preview().room, usedBytes: 2_000, rotationBytes: 1_000 } });
    expect(estimate(already, new Set([entryKey(id(1))]), new Set()).losesRotation).toBe(false);
  });

  it('has nothing to write when nothing is chosen', () => {
    expect(estimate(preview(), new Set(), new Set()).empty).toBe(true);
  });
});

describe('keep newest version', () => {
  const entry = (updatedAt: number, hereUpdatedAt: number | null) => ({
    ...preview().entries[0]!,
    changed: true,
    updatedAt,
    hereUpdatedAt,
  });

  it('takes the file\'s copy only when it was edited later', () => {
    expect(newestOf(entry(2, 1))).toBe('replace');
    expect(newestOf(entry(1, 2))).toBe('keep');
  });

  it('overwrites nothing on a tie, or with no date here to compare', () => {
    expect(newestOf(entry(1, 1))).toBe('keep');
    expect(newestOf(entry(1, null))).toBe('keep');
  });
});

describe('the order the pictures page lists them in', () => {
  const picture = (n: number, state: 'new' | 'already-here' | 'missing' | 'too-large', byteLength: number) => ({
    id: id(n),
    mediaType: 'image/jpeg',
    byteLength,
    state,
    entries: [],
    fills: false,
  });

  it('lists what can come first, then what cannot, then what is already here, largest first in each', () => {
    const shown = [
      picture(1, 'already-here', 900),
      picture(2, 'new', 100),
      picture(3, 'missing', 0),
      picture(4, 'new', 500),
      picture(5, 'already-here', 50),
      picture(6, 'too-large', 9_000),
    ];
    expect(picturesInOrder(shown).map((a) => a.id)).toEqual([id(4), id(2), id(6), id(3), id(1), id(5)]);
  });
});
