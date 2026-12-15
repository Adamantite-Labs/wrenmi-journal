import type { Editor } from '@tiptap/core';
import { useEffect, useState } from 'react';

export function repointOpen(editor: Editor, from: string, to: string): void {
  const { state } = editor;
  const tr = state.tr;
  state.doc.descendants((node, pos) => {
    if (node.attrs['blobId'] === from) tr.setNodeMarkup(pos, undefined, { ...node.attrs, blobId: to });
  });
  if (!tr.docChanged) return;
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export function useEditable(editor: Editor): boolean {
  const [editable, setEditable] = useState(editor.isEditable);
  useEffect(() => {
    const read = (): void => setEditable(editor.isEditable);
    read();
    editor.on('update', read);
    editor.on('transaction', read);
    return () => {
      editor.off('update', read);
      editor.off('transaction', read);
    };
  }, [editor]);
  return editable;
}
