import type { JSONContent } from '@tiptap/core';

export function looksLikeMarkdown(text: string): boolean {
  if (/^(?: {0,3})(?:#{1,6}[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|>|```|~~~|\|.*\|[ \t]*$)/m.test(text)) return true;
  if (/\$(?=\S)[^$\n]*\S\$(?!\d)|^\s*\$\$/m.test(text)) return true;
  return /\*\*[^*\n]+\*\*|__[^_\n]+__|==[^=\n]+==|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\(/.test(text);
}

export function toEditorContent(blocks: readonly Record<string, unknown>[]): JSONContent[] {
  return blocks.map(toEditorNode);
}

function toEditorNode(node: Record<string, unknown>): JSONContent {
  const type = String(node['type']);
  const attrs = node['attrs'] as Record<string, unknown> | undefined;
  if (type === 'text') {
    const marks = node['marks'] as NonNullable<JSONContent['marks']> | undefined;
    return { type, text: String(node['text'] ?? ''), ...(marks === undefined ? {} : { marks }) };
  }
  if (type === 'codeBlock' || type === 'keptAsWritten') {
    const text = String(node['text'] ?? '');
    return { type, ...(attrs === undefined ? {} : { attrs }), content: text === '' ? [] : [{ type: 'text', text }] };
  }
  const content = node['content'] as Record<string, unknown>[] | undefined;
  return {
    type,
    ...(attrs === undefined ? {} : { attrs }),
    ...(content === undefined ? {} : { content: content.map(toEditorNode) }),
  };
}

export function pasteContent(blocks: readonly Record<string, unknown>[]): JSONContent[] {
  const content = toEditorContent(blocks);
  const only = content[0];
  if (content.length === 1 && only?.type === 'paragraph') return only.content ?? [];
  return content;
}
