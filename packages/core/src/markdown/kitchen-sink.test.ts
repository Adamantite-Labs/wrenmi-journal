import { describe, expect, it } from 'vitest';

import source from '../../../../fixtures/markdown/kitchen-sink.md?raw';
import fixture from '../../../../fixtures/markdown/kitchen-sink.json' with { type: 'json' };

import { documentFrom } from '../crdt/document.js';

import { KEPT_REASONS, MARKS, NODES, documentOf, parseMarkdown, stateToMarkdown, type Block, type InlineNode } from './index.js';

const READ = { footnotes: true, noteId: (label: string) => label.padStart(12, '0') };

const state = Uint8Array.from(atob(fixture.state), (c) => c.charCodeAt(0));
const committed = documentOf(documentFrom(state)).doc;

function walk(blocks: readonly (Block | InlineNode)[], nodes: Set<string>, marks: Set<string>, kept: Set<string>): void {
  for (const node of blocks) {
    nodes.add(node.type);
    if (node.type === 'text') for (const mark of node.marks ?? []) marks.add(mark.type);
    if (node.type === 'keptAsWritten') kept.add(node.attrs.reason);
    if ('content' in node && Array.isArray(node.content)) walk(node.content as (Block | InlineNode)[], nodes, marks, kept);
  }
}

describe('the kitchen-sink fixture', () => {
  it('is what the converter makes of kitchen-sink.md (npm run fixture:markdown)', () => {
    expect(committed).toEqual(parseMarkdown(source, READ).doc);
  });

  it('holds every node, every mark and every reason for keeping something', () => {
    const nodes = new Set<string>();
    const marks = new Set<string>();
    const kept = new Set<string>();
    walk(committed.content, nodes, marks, kept);
    nodes.delete('text');
    expect([...nodes].sort()).toEqual(Object.keys(NODES).sort());
    expect([...marks].sort()).toEqual([...MARKS].sort());
    expect([...kept].sort()).toEqual([...KEPT_REASONS].sort());
  });

  it('goes back out as the note it came from', () => {
    expect(stateToMarkdown(state).markdown).toBe(source);
  });
});
