import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';

import type {
  AttachmentMetadataPolicy,
  ImageOptimisation,
  ReadMarkdownResponse,
  WebPictures,
} from '@wrenmi/api-contract';
import { DEFAULT_WEB_PICTURES, NOTES_MAP } from '@wrenmi/api-contract';

import { AttachmentImage } from './AttachmentImage.js';
import { PictureMove } from './image-move.js';
import { AUDIO_ACCEPT, AttachmentAudio, isAudioFile } from './AttachmentAudio.js';
import { AttachmentFile } from './AttachmentFile.js';
import { filesIn } from './save-files.js';
import { stopAllAudio } from './audio-playback.js';
import { chooseMainAudio, mainAudioOf, removeMainAudio, type Clip } from './entry-audio.js';
import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { WrenmiLink, linkIdsIn, parseLink } from './entry-link.js';
import { EntryEmbed } from './entry-embed.js';
import { LinkSuggest, LinkSuggestions } from './link-suggest.js';
import { chooseThumbnail, removeThumbnail, thumbnailOf } from './entry-thumbnail.js';
import { looksLikeMarkdown, pasteContent } from './markdown-paste.js';
import {
  ingestAudio,
  ingestFiles,
  ingestImages,
  type IngestAnswers,
  type IngestQuestions,
  type IngestReport,
  type TooLarge,
} from './ingest.js';
import { call, pasteSource, webPageAdder, webPicturesDownloader, type Transport } from './transport.js';
import { AddWebPage } from './AddWebPage.js';
import { requestPreview } from './save-files.js';
import { LinkQuestion, isWebLink, openWebLink } from './LinkQuestion.js';
import { WebPicture, setWorking } from './web-picture.js';
import { takeEditorFocus, usePanelDismiss, useRovingFocus } from './keyboard.js';
import { TableMenu, TableSizePicker, insertTable, isInTable } from './table.js';
import { setAttacher, type AttachKind } from './attach.js';
import { Mark } from './attach-icons.js';
import { FindInEntry, onFindRequests, takeJump, wordsToFind } from './find.js';
import { Spellcheck } from './spell-plugin.js';
import { FindBar, JUMP_MS, highlight, unhighlight } from './FindBar.js';
import { SectionAnchors, goToFile, goToSection, onSectionRequests, takeSection } from './sections.js';
import { requestFilePreview } from './FilePreview.js';
import { ICON_ORIGIN } from './icons.js';
import { EditorMenu, ReadingMenu, SelectionBar, requestLinkBox, type MenuAt } from './SelectionMenu.js';
import { EntryNotes, NoteBox, addNote } from './notes.js';
import {
  settlePictures,
  takePictures,
  type PastedPicture,
  type WebPicturesAnswer,
  type WebPicturesQuestion,
  type WebPicturesReport,
} from './web-paste.js';

export interface RichEditorProps {
  readonly transport: Transport;
  readonly readOnly?: boolean;
  readonly state: Uint8Array;
  readonly onDirty: () => void;
  readonly docRef: RefObject<Y.Doc | null>;
  readonly docId: string;
  readonly metadataPolicy: AttachmentMetadataPolicy;
  readonly imageOptimisation: ImageOptimisation;
  readonly maxAttachmentBytes: number;
  readonly onTooLarge?: (file: File, info: TooLarge) => Promise<'optimise' | 'cancel'>;
  readonly onAsk?: (file: File, asking: IngestQuestions) => Promise<IngestAnswers | null>;
  readonly onIngest?: (report: IngestReport) => void;
  readonly onThumbnail?: (blobId: string | null) => void;
  readonly onMainAudio?: ((clip: Clip | null) => void) | undefined;
  readonly onFiles?: ((count: number) => void) | undefined;
  readonly onLinks?: ((ids: ReadonlySet<string>) => void) | undefined;
  readonly onNotes?: ((doc: Y.Doc) => void) | undefined;
  readonly webPictures?: WebPictures | undefined;
  readonly onAskWebPictures?: ((question: WebPicturesQuestion) => Promise<WebPicturesAnswer>) | undefined;
  readonly onRememberWebPictures?: ((download: 'always' | 'never') => void) | undefined;
  readonly onWebPictures?: ((report: WebPicturesReport) => void) | undefined;
  readonly askBeforeOpeningLinks?: boolean | undefined;
  readonly onStopAskingLinks?: (() => void) | undefined;
}

export type { IngestReport } from './ingest.js';

export function RichEditor({
  transport,
  state,
  onDirty,
  docRef,
  docId,
  metadataPolicy,
  imageOptimisation,
  maxAttachmentBytes,
  onAsk,
  onTooLarge,
  onIngest,
  onThumbnail,
  onMainAudio,
  onFiles,
  onLinks,
  onNotes,
  webPictures = DEFAULT_WEB_PICTURES,
  onAskWebPictures,
  onRememberWebPictures,
  onWebPictures,
  askBeforeOpeningLinks = true,
  onStopAskingLinks,
  readOnly = false,
}: RichEditorProps) {
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const initial = useRef(state);
  initial.current = state;

  const doc = useMemo(() => {
    const created = new Y.Doc();
    const seed = initial.current;
    if (seed.length > 0) Y.applyUpdate(created, seed);
    return created;
  }, [docId]);

  docRef.current = doc;

  useEffect(() => {
    if (onLinks === undefined) return;
    const body = doc.getXmlFragment('body');
    let last = '';
    const report = (): void => {
      const ids = linkIdsIn(body);
      const key = [...ids].sort().join(' ');
      if (key === last) return;
      last = key;
      onLinks(ids);
    };
    report();
    body.observeDeep(report);
    return () => body.unobserveDeep(report);
  }, [doc, onLinks]);

  useEffect(() => {
    if (onNotes === undefined) return;
    const notes = doc.getMap(NOTES_MAP);
    const report = (): void => onNotes(doc);
    report();
    notes.observe(report);
    return () => notes.unobserve(report);
  }, [doc, onNotes]);

  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const addWebPage = webPageAdder();
  const [addingPage, setAddingPage] = useState(false);
  const [askingLink, setAskingLink] = useState<string | null>(null);
  const askLinksRef = useRef(askBeforeOpeningLinks);
  askLinksRef.current = askBeforeOpeningLinks;
  const findQuery = useRef<{ text: string; mode: 'anywhere' | 'words' } | null>(null);
  const [finding, setFinding] = useState(false);
  const [noting, setNoting] = useState(false);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const onFindQuery = useCallback((text: string) => {
    findQuery.current = text.trim() === '' ? null : { text, mode: 'anywhere' };
  }, []);

  const editor = useEditor(
    {
      editable: !readOnlyRef.current,
      extensions: [
        StarterKit.configure({ undoRedo: false, link: { openOnClick: false } }),
        LinkKey,
        Spellcheck,
        ReadingLock.configure({ reading: () => readOnlyRef.current }),
        ...DIALECT_EXTENSIONS,
        Collaboration.configure({ document: doc, field: 'body' }),
        AttachmentImage.configure({
          transport,
          imageOptimisation,
          onReplaceMissing: (apply) => replaceMissing(apply),
          thumbnail: {
            current: () => thumbnailOf(doc),
            choose: (blobId) => chooseThumbnail(doc, blobId),
            remove: () => removeThumbnail(doc),
          },
        }),
        PictureMove,
        AttachmentAudio.configure({
          transport,
          main: {
            current: () => mainAudioOf(doc)?.blobId ?? null,
            choose: (blobId) => chooseMainAudio(doc, blobId),
            remove: () => removeMainAudio(doc),
            subscribe: (changed) => {
              doc.on('update', changed);
              return () => doc.off('update', changed);
            },
          },
        }),
        AttachmentFile.configure({ transport }),
        WrenmiLink,
        SectionAnchors,
        EntryEmbed,
        LinkSuggest,
        FindInEntry.configure({ query: () => findQuery.current }),
        WebPicture.configure({
          ...(webPicturesDownloader() === undefined
            ? {}
            : {
                onDownload: (src: string, alt: string | null, token: string, page: string | null) =>
                  settle([{ token, src, alt, inline: null }], { page }),
              }),
          canDownload: () => webPicturesRef.current.download !== 'never',
        }),
      ],
      injectCSS: false,
      editorProps: {
        ...(readOnlyRef.current ? { attributes: { tabindex: '0' } } : {}),
        attributes: {
          class: 'prose',
          spellcheck: 'false',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Entry text',
        },
        handlePaste: (_view, event) =>
          insertFiles(event.clipboardData?.files) ||
          insertLink(event.clipboardData) ||
          insertMarkdown(event.clipboardData),
        transformPastedHTML: (html) => {
          const taken = takePictures(html);
          if (taken.pictures.length > 0) {
            for (const picture of taken.pictures) setWorking(picture.token, true);
            setTimeout(() => settle(taken.pictures, null), 0);
          }
          return taken.html;
        },
        handleDrop: (view, event) => (view.dragging !== null ? false : insertFiles((event as DragEvent).dataTransfer?.files)),
        handleDOMEvents: {
          click: (view, event) => {
            const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
            if (anchor === null || !view.dom.contains(anchor) || event.button !== 0) return false;
            const href = anchor.getAttribute('href');
            if (!isWebLink(href)) return false;
            if (event.ctrlKey || event.metaKey) {
              event.preventDefault();
              openWebLink(href);
              return true;
            }
            if (askLinksRef.current) setAskingLink(href);
            else openWebLink(href);
            return false;
          },
        },
        handleClick: (view, _pos, event) => {
          if (event.target !== view.dom) return false;
          const blocks = Array.from(view.dom.children);
          let above = -1;
          blocks.forEach((block, i) => {
            if (block.getBoundingClientRect().bottom <= event.clientY) above = i;
          });
          const { doc } = view.state;
          if (above < 0 || above >= doc.childCount) return false;
          if (doc.child(above).lastChild?.type.name !== 'attachmentImage') return false;

          let after = 0;
          for (let i = 0; i <= above; i += 1) after += doc.child(i).nodeSize;
          const next = above + 1 < doc.childCount ? doc.child(above + 1) : null;
          const editor = editorRef.current;
          if (editor === null) return false;
          if (next?.isTextblock === true) {
            return editor.chain().setTextSelection(after + 1).focus().run();
          }
          return editor
            .chain()
            .insertContentAt(after, { type: 'paragraph' })
            .setTextSelection(after + 1)
            .focus()
            .run();
        },
      },
    },
    [doc],
  );

  const insertFiles = (files: FileList | readonly File[] | null | undefined): boolean => {
    const all = Array.from(files ?? []);
    const images = all.filter((file) => file.type.startsWith('image/'));
    const audio = all.filter((file) => !file.type.startsWith('image/') && isAudioFile(file));
    const others = all.filter((file) => !file.type.startsWith('image/') && !isAudioFile(file));
    if (images.length === 0 && audio.length === 0 && others.length === 0) return false;

    if (others.length > 0) {
      void ingestFiles(others, {
        transport,
        metadataPolicy,
        maxAttachmentBytes,
        onAsk,
        onIngest,
        insert: (blobId, name) => {
          editorRef.current?.chain().focus().insertFile(blobId, name).run();
        },
      });
    }

    if (audio.length > 0) {
      void ingestAudio(audio, {
        transport,
        metadataPolicy,
        maxAttachmentBytes,
        onAsk,
        onIngest,
        insert: (blobId, name) => {
          editorRef.current?.chain().focus().insertAudio(blobId, name).run();
        },
      });
    }
    if (images.length === 0) return true;

    void ingestImages(images, {
      transport,
      metadataPolicy,
      imageOptimisation,
      maxAttachmentBytes,
      onAsk,
      onTooLarge,
      onIngest,
      insert: (blobId, name) => {
        editorRef.current?.chain().focus().insertAttachment(blobId, name).run();
      },
    });
    return true;
  };

  const insertLink = (data: DataTransfer | null | undefined): boolean => {
    const target = parseLink(data?.getData('text/plain') ?? '');
    if (target === null) return false;
    editorRef.current?.chain().focus().insertWrenmiLink(target).run();
    return true;
  };

  const insertMarkdown = (data: DataTransfer | null | undefined): boolean => {
    if (data === null || data === undefined || data.types.includes('text/html')) return false;
    const text = data.getData('text/plain');
    if (text === '' || !looksLikeMarkdown(text)) return false;
    void call<ReadMarkdownResponse>(transport, 'POST', '/markdown/document', { markdown: text }).then(
      (read) => editorRef.current?.chain().focus().insertContent(pasteContent(read.content)).run(),
      () => editorRef.current?.chain().focus().insertContent(text).run(),
    );
    return true;
  };

  const webPicturesRef = useRef(webPictures);
  webPicturesRef.current = webPictures;

  const repointFile = (was: string, now: string): void => {
    const editor = editorRef.current;
    if (editor === null || editor.isDestroyed) return;
    const tr = editor.state.tr;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'attachmentFile' && node.attrs.blobId === was) tr.setNodeMarkup(pos, undefined, { ...node.attrs, blobId: now });
    });
    if (tr.docChanged) editor.view.dispatch(tr);
  };

  const placeholderAt = (token: string): number | null => {
    const editor = editorRef.current;
    if (editor === null || editor.isDestroyed) return null;
    let found: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (node.type.name === 'webPicture' && node.attrs.pending === token) found = pos;
      return true;
    });
    return found;
  };

  const settle = (
    pictures: readonly PastedPicture[],
    pressed: { readonly page: string | null } | null,
  ): void => {
    for (const picture of pictures) setWorking(picture.token, true);
    void settlePictures(pictures, {
      transport,
      settings: webPicturesRef.current,
      alreadyAgreed: pressed !== null,
      ask: (question) => onAskWebPictures?.(question) ?? Promise.resolve({ download: false, remember: false }),
      remember: onRememberWebPictures,
      download: webPicturesDownloader(),
      pageOf: pressed === null ? pasteSource : () => Promise.resolve(pressed.page),
      resolve: (token, stored, page) => {
        setWorking(token, false);
        const editor = editorRef.current;
        const at = placeholderAt(token);
        if (editor === null || at === null) return;
        const node = editor.state.doc.nodeAt(at);
        if (node === null) return;
        const tr =
          stored === null
            ? editor.state.tr.setNodeMarkup(at, undefined, {
                ...node.attrs,
                pending: null,
                page: page ?? node.attrs.page,
              })
            : editor.state.tr.replaceWith(
                at,
                at + node.nodeSize,
                editor.schema.nodes.attachmentImage!.create({
                  blobId: stored.blobId,
                  alt: stored.alt,
                  source: stored.source,
                }),
              );
        editor.view.dispatch(tr);
      },
      drop: (token) => {
        setWorking(token, false);
        const editor = editorRef.current;
        const at = placeholderAt(token);
        if (editor === null || at === null) return;
        const node = editor.state.doc.nodeAt(at);
        if (node !== null) editor.view.dispatch(editor.state.tr.delete(at, at + node.nodeSize));
      },
      onReport: onWebPictures,
    }).finally(() => {
      for (const picture of pictures) setWorking(picture.token, false);
    });
  };

  const replaceMissing = (apply: (blobId: string) => void): void => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.addEventListener('change', () => {
      const chosen = picker.files?.[0];
      if (chosen === undefined) return;
      void ingestImages([chosen], {
        transport,
        metadataPolicy,
        imageOptimisation,
        maxAttachmentBytes,
        onAsk,
        onTooLarge,
        onIngest,
        insert: (blobId) => apply(blobId),
      });
    });
    picker.click();
  };

  const onDirtyRef = useRef(onDirty);
  onDirtyRef.current = onDirty;
  const onThumbnailRef = useRef(onThumbnail);
  onThumbnailRef.current = onThumbnail;
  const onMainAudioRef = useRef(onMainAudio);
  onMainAudioRef.current = onMainAudio;
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  useEffect(() => {
    const handler = (_update: Uint8Array, origin: unknown) => {
      if (origin === ICON_ORIGIN) return;
      onDirtyRef.current();
      onThumbnailRef.current?.(thumbnailOf(doc));
      onMainAudioRef.current?.(mainAudioOf(doc));
      onFilesRef.current?.(filesIn(doc).length);
    };
    onThumbnailRef.current?.(thumbnailOf(doc));
    onMainAudioRef.current?.(mainAudioOf(doc));
    onFilesRef.current?.(filesIn(doc).length);
    doc.on('update', handler);
    return () => doc.off('update', handler);
  }, [doc]);

  useEffect(() => () => stopAllAudio(), [doc]);

  editorRef.current = editor;

  useEffect(() => {
    if (editor !== null && takeEditorFocus(docId)) {
      if (editor.isEditable) editor.commands.focus('end');
      else focusWriting(editor);
    }
  }, [editor, docId]);

  useEffect(() => {
    if (editor === null) return;
    let fade: ReturnType<typeof setTimeout> | undefined;
    const jump = () => {
      const words = takeJump(docId);
      if (words === null) return;
      setTimeout(() => {
        if (editor.isDestroyed) return;
        const matches = highlight(editor, words, 'words', 0, true);
        const first = matches[0];
        if (first === undefined) {
          const title = editor.view.dom.closest('[data-region="entry"]')?.querySelector('input.title');
          if (title instanceof HTMLElement) {
            title.classList.remove('revealed');
            void title.offsetWidth;
            title.classList.add('revealed');
            fade = setTimeout(() => title.classList.remove('revealed'), JUMP_MS);
          }
          return;
        }
        editor.commands.setTextSelection(first.from);
        focusWriting(editor);
        editor.view.dom.querySelector('.find-now')?.scrollIntoView?.({ block: 'center' });
        if (fade !== undefined) clearTimeout(fade);
        fade = setTimeout(() => {
          if (findQuery.current === null) unhighlight(editor);
        }, JUMP_MS);
      }, 0);
    };
    jump();
    const find = () => {
      if (editor.state.doc.textContent.trim() !== '') setFinding(true);
    };
    const stop = onFindRequests(docId, find, jump);
    return () => {
      stop();
      if (fade !== undefined) clearTimeout(fade);
    };
  }, [editor, docId]);

  useEffect(() => {
    if (editor === null) return;
    const go = () => {
      const anchor = takeSection(docId);
      if (anchor === null) return;
      setTimeout(() => {
        if (editor.isDestroyed) return;
        if (anchor.startsWith('file:')) {
          const blobId = anchor.slice('file:'.length);
          if (!goToFile(editor, blobId)) requestFilePreview(blobId);
        } else goToSection(editor, anchor);
      }, 0);
    };
    go();
    return onSectionRequests(docId, go);
  }, [editor, docId]);

  const openMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (editor === null || event.defaultPrevented) return;
    const { view } = editor;
    if (!(event.target instanceof Node) || !view.dom.contains(event.target)) return;
    event.preventDefault();
    const keyed = event.clientX === 0 && event.clientY === 0;
    const chipDom = event.target instanceof Element ? event.target.closest('.entry-link') : event.target.parentElement?.closest('.entry-link');
    const missDom = event.target instanceof Element ? event.target.closest('.misspelled') : event.target.parentElement?.closest('.misspelled');
    const hit = keyed ? null : view.posAtCoords({ left: event.clientX, top: event.clientY });
    const { from, to, empty } = view.state.selection;
    const inSelection = !empty && (keyed || (hit !== null && hit.pos >= from && hit.pos <= to));
    if (inSelection) { /* ignored */ } else if (missDom !== null && missDom !== undefined && (chipDom === null || chipDom === undefined)) {
      const at = view.posAtDOM(missDom, 0);
      editor.commands.setTextSelection(Math.min(at + 1, view.state.doc.content.size));
    } else if (chipDom !== null && chipDom !== undefined) {
      const at = view.posAtDOM(chipDom, 0);
      const pos = [at, at - 1, at + 1].find((p) => {
        const node = p >= 0 && p <= view.state.doc.content.size ? view.state.doc.nodeAt(p) : null;
        return node?.type.name === 'wrenmiLink' || node?.type.name === 'wikiLink';
      });
      if (pos !== undefined) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    } else if (hit !== null) {
      editor.commands.setTextSelection(hit.pos);
    }
    const cursor = (() => {
      try {
        const where = view.coordsAtPos(view.state.selection.head);
        return { x: where.left, y: where.bottom + 4 };
      } catch {
        return { x: 16, y: 16 };
      }
    })();
    setMenuAt(keyed ? cursor : { x: event.clientX, y: event.clientY });
  };

  useEffect(() => {
    if (editor === null) return;
    if (readOnly) editor.view.dom.setAttribute('tabindex', '0');
    if (editor.isEditable === readOnly) editor.setEditable(!readOnly);
    if (!readOnly) editor.view.dom.removeAttribute('tabindex');
  }, [editor, readOnly]);

  if (editor === null) return <div className="editor-body">Loading…</div>;

  return (
    <div
      className="editor-body"
      onContextMenu={openMenu}
      onMouseDown={(event) => {
        if (editor === null || readOnly || event.target !== event.currentTarget) return;
        const writing = editor.view.dom.getBoundingClientRect();
        if (event.clientY <= writing.bottom) return;
        event.preventDefault();
        const { doc } = editor.state;
        if (doc.lastChild?.lastChild?.type.name === 'attachmentImage') {
          editor
            .chain()
            .insertContentAt(doc.content.size, { type: 'paragraph' })
            .focus('end')
            .run();
        } else {
          editor.commands.focus('end');
        }
      }}
    >
      {readOnly ? (
        <div className="toolbar reading-toolbar" role="toolbar" aria-label="Reading">
          <button type="button" aria-label="Find in this entry" title="Find in this entry" aria-pressed={finding} onClick={() => setFinding((was) => !was)}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4 4" />
            </svg>
          </button>
        </div>
      ) : (
        <Toolbar
          editor={editor}
          onPick={(files) => void insertFiles(files)}
          finding={finding}
          onFind={() => setFinding((was) => !was)}
          onAddWebPage={addWebPage === undefined ? undefined : () => setAddingPage(true)}
        />
      )}
      {askingLink !== null && (
        <LinkQuestion
          href={askingLink}
          onAnswer={({ open, stopAsking }) => {
            setAskingLink(null);
            if (stopAsking) onStopAskingLinks?.();
            if (open) openWebLink(askingLink);
          }}
        />
      )}
      {addingPage && addWebPage !== undefined && (
        <AddWebPage
          add={addWebPage}
          onAdded={(file, address, choosePages) =>
            void ingestFiles([file], {
              transport,
              metadataPolicy,
              maxAttachmentBytes,
              onAsk,
              onIngest,
              source: { kind: 'web', address },
              insert: (blobId, name) => {
                editorRef.current?.chain().focus().insertFile(blobId, name).run();
                if (choosePages) requestPreview({ blobId, name, choose: true, onReplaced: (now) => repointFile(blobId, now) });
              },
            })
          }
          onClose={() => {
            setAddingPage(false);
            editorRef.current?.commands.focus();
          }}
        />
      )}
      {finding && (
        <FindBar
          editor={editor}
          initial={wordsToFind(docId)}
          onQuery={onFindQuery}
          onClose={() => setFinding(false)}
        />
      )}
      <EditorContent editor={editor} />
      <EntryNotes
        editor={editor}
        docId={docId}
        readOnly={readOnly}
        onLink={(href) => {
          if (!isWebLink(href)) return;
          if (askLinksRef.current) setAskingLink(href);
          else openWebLink(href);
        }}
      />
      <LinkSuggestions editor={editor} />
      {!readOnly && <SelectionBar editor={editor} docId={docId} onAddNote={() => setNoting(true)} />}
      {noting && !readOnly && (
        <NoteBox
          docId={docId}
          initial={null}
          number={null}
          onCancel={() => {
            setNoting(false);
            editor.commands.focus();
          }}
          onSave={(content, tags) => {
            setNoting(false);
            addNote(editor, content, tags);
          }}
        />
      )}
      {!readOnly && menuAt !== null && <EditorMenu editor={editor} docId={docId} at={menuAt} onClose={() => setMenuAt(null)} />}
      {readOnly && menuAt !== null && <ReadingMenu editor={editor} at={menuAt} onClose={() => setMenuAt(null)} />}
    </div>
  );
}

function focusWriting(editor: NonNullable<ReturnType<typeof useEditor>>): void {
  if (editor.isEditable) {
    editor.view.focus();
    return;
  }
  editor.view.dom.focus({ preventScroll: true });
}

const ReadingLock = Extension.create<{ reading: () => boolean }>({
  name: 'readingLock',
  addOptions() {
    return { reading: () => false };
  },
  addProseMirrorPlugins() {
    const reading = this.options.reading;
    return [
      new Plugin({
        filterTransaction: (tr) => !(reading() && tr.docChanged && tr.getMeta('y-sync$') === undefined),
      }),
    ];
  },
});

const LinkKey = Extension.create({
  name: 'linkKey',
  addKeyboardShortcuts() {
    return {
      'Mod-k': () => {
        requestLinkBox(this.editor);
        return true;
      },
    };
  },
});

const TOOLBAR_KEYS = { items: 'button:not(.panel-item)', orientation: 'horizontal' } as const;

type ToolbarEditor = NonNullable<ReturnType<typeof useEditor>>;

const BLOCKS: readonly {
  readonly name: string;
  readonly mark: string;
  readonly group: number;
  readonly active: (editor: ToolbarEditor) => boolean;
  readonly run: (editor: ToolbarEditor) => void;
}[] = [
  { name: 'Normal text', mark: 'T', group: 0, active: () => true, run: (e) => void e.chain().focus().clearNodes().setParagraph().run() },
  { name: 'Heading 1', mark: 'H1', group: 0, active: (e) => e.isActive('heading', { level: 1 }), run: (e) => void e.chain().focus().toggleHeading({ level: 1 }).run() },
  { name: 'Heading 2', mark: 'H2', group: 0, active: (e) => e.isActive('heading', { level: 2 }), run: (e) => void e.chain().focus().toggleHeading({ level: 2 }).run() },
  { name: 'Quote', mark: '“”', group: 0, active: (e) => e.isActive('blockquote'), run: (e) => void e.chain().focus().toggleBlockquote().run() },
  { name: 'Bulleted list', mark: '•', group: 1, active: (e) => e.isActive('bulletList'), run: (e) => void e.chain().focus().toggleBulletList().run() },
  { name: 'Numbered list', mark: '1.', group: 1, active: (e) => e.isActive('orderedList'), run: (e) => void e.chain().focus().toggleOrderedList().run() },
  { name: 'Checklist', mark: '☑', group: 1, active: (e) => e.isActive('taskList'), run: (e) => void e.chain().focus().toggleTaskList().run() },
  { name: 'Code block', mark: '</>', group: 2, active: (e) => e.isActive('codeBlock'), run: (e) => void e.chain().focus().toggleCodeBlock().run() },
  { name: 'Formula', mark: '∑', group: 2, active: (e) => e.isActive('mathBlock'), run: (e) => void e.chain().focus().insertMathBlock().run() },
];

function Toolbar({
  editor,
  onPick,
  finding,
  onFind,
  onAddWebPage,
}: {
  editor: NonNullable<ReturnType<typeof useEditor>>;
  onPick: (files: FileList | null) => void;
  finding: boolean;
  onFind: () => void;
  onAddWebPage?: (() => void) | undefined;
}) {
  const [, force] = useState(0);
  useEffect(() => {
    const rerender = () => force((n) => n + 1);
    editor.on('selectionUpdate', rerender);
    editor.on('transaction', rerender);
    return () => {
      editor.off('selectionUpdate', rerender);
      editor.off('transaction', rerender);
    };
  }, [editor]);

  const bar = useRef<HTMLDivElement | null>(null);
  useRovingFocus(bar, TOOLBAR_KEYS);

  const imageInput = useRef<HTMLInputElement | null>(null);
  const audioInput = useRef<HTMLInputElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const attachBox = useRef<HTMLSpanElement | null>(null);
  const [attaching, setAttaching] = useState(false);
  usePanelDismiss(attaching, attachBox, () => setAttaching(false));
  useEffect(() => {
    setAttacher({
      kinds: onAddWebPage === undefined ? ['image', 'audio', 'file'] : ['image', 'audio', 'file', 'web'],
      attach: (kind) => {
        if (kind === 'web') onAddWebPage?.();
        else ({ image: imageInput, audio: audioInput, file: fileInput })[kind].current?.click();
      },
    });
    return () => setAttacher(null);
  }, [onAddWebPage]);
  const formatBox = useRef<HTMLSpanElement | null>(null);
  const [formatting, setFormatting] = useState(false);
  usePanelDismiss(formatting, formatBox, () => setFormatting(false));
  const blockNow = [...BLOCKS].reverse().find((block) => block.active(editor)) ?? BLOCKS[0]!;
  const tableBox = useRef<HTMLSpanElement | null>(null);
  const [tabling, setTabling] = useState(false);
  usePanelDismiss(tabling, tableBox, () => setTabling(false));
  const inTable = isInTable(editor.state);

  const attachTile = (name: string, input: React.RefObject<HTMLInputElement | null> | null, mark: AttachKind, act?: () => void) => (
    <button
      type="button"
      className="panel-item attach-tile"
      autoFocus={name === 'Image'}
      onClick={() => {
        setAttaching(false);
        if (act !== undefined) act();
        else input?.current?.click();
      }}
    >
      <Mark of={mark} size={20} />
      {name}
    </button>
  );

  const button = (label: string, name: string, active: boolean, run: () => void) => (
    <button
      type="button"
      className={active ? 'on' : ''}
      aria-label={name}
      aria-pressed={active}
      title={name}
      onMouseDown={(e) => {
        e.preventDefault();
        run();
      }}
      onClick={(e) => {
        if (e.detail === 0) run();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting" ref={bar}>
      <span className="tool-pop" ref={formatBox}>
        <button
          type="button"
          className="format-open"
          aria-haspopup="menu"
          aria-expanded={formatting}
          aria-label={`Format: ${blockNow.name}`}
          title="Format"
          onClick={() => setFormatting((was) => !was)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />
          </svg>
          Format
          <span className="format-caret" aria-hidden="true">▾</span>
        </button>
        {formatting && (
          <div
            className="tree-menu tool-panel format-menu"
            role="menu"
            aria-label="Format"
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              event.stopPropagation();
              const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
              const at = items.indexOf(document.activeElement as HTMLElement);
              items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
            }}
          >
            {BLOCKS.map((block, i) => (
              <span key={block.name} style={{ display: 'contents' }}>
                {i > 0 && block.group !== BLOCKS[i - 1]!.group && <hr />}
                <button
                  type="button"
                  role="menuitemradio"
                  className="panel-item"
                  aria-checked={block.name === blockNow.name}
                  autoFocus={block.name === blockNow.name}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setFormatting(false);
                    block.run(editor);
                  }}
                >
                  <span className="format-mark" aria-hidden="true">
                    {block.mark}
                  </span>
                  {block.name}
                  {block.name === blockNow.name && (
                    <span className="format-tick" aria-hidden="true">
                      ✓
                    </span>
                  )}
                </button>
              </span>
            ))}
          </div>
        )}
      </span>
      {button('B', 'Bold', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
      {button('I', 'Italic', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
      <span className="toolbar-gap" aria-hidden="true" />
      <span className="tool-pop" ref={tableBox}>
        <button
          type="button"
          className="table-open"
          aria-haspopup={inTable ? 'menu' : 'dialog'}
          aria-expanded={tabling}
          aria-label={inTable ? 'Table options' : 'Add a table'}
          title={inTable ? 'Table options' : 'Add a table'}
          onMouseDown={(event) => {
            if (inTable) event.preventDefault();
          }}
          onClick={() => setTabling((was) => !was)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
            <path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10M15 9.5v10" />
          </svg>
          Table
        </button>
        {tabling &&
          (inTable ? (
            <TableMenu editor={editor} onDone={() => setTabling(false)} />
          ) : (
            <TableSizePicker
              onInsert={(columns, rows) => {
                setTabling(false);
                insertTable(editor, columns, rows);
              }}
            />
          ))}
      </span>
      <div className="attach-inputs" hidden>
        <label className="pick-photo">
          Add image…
          <input
            ref={imageInput}
            type="file"
            accept="image/*"
            multiple
            aria-label="Add image"
            onChange={(event) => {
              onPick(event.target.files);
              event.target.value = '';
            }}
          />
        </label>
        <label className="pick-photo pick-audio">
          Add audio…
          <input
            ref={audioInput}
            type="file"
            accept={AUDIO_ACCEPT}
            multiple
            aria-label="Add audio"
            onChange={(event) => {
              onPick(event.target.files);
              event.target.value = '';
            }}
          />
        </label>
        <label className="pick-photo pick-file">
          Add file…
          <input
            ref={fileInput}
            type="file"
            multiple
            aria-label="Add file"
            onChange={(event) => {
              onPick(event.target.files);
              event.target.value = '';
            }}
          />
        </label>
      </div>
      <span className="tool-pop" ref={attachBox}>
        <button
          type="button"
          className="attach-open"
          aria-haspopup="dialog"
          aria-expanded={attaching}
          onClick={() => setAttaching((was) => !was)}
        >
          <Mark of="clip" size={18} />
          Attach
        </button>
        {attaching && (
          <div className="tool-panel attach-panel" role="dialog" aria-label="Attach to this entry">
            <p className="tool-panel-title">Attach to this entry</p>
            <div className="attach-tiles">
              {attachTile('Image', imageInput, 'image')}
              {attachTile('Audio', audioInput, 'audio')}
              {attachTile('File', fileInput, 'file')}
              {onAddWebPage !== undefined &&
                attachTile('Web page', null, 'web', onAddWebPage)}
            </div>
          </div>
        )}
      </span>
      <button
        type="button"
        className="find-open"
        aria-label="Find in this entry"
        title="Find in this entry"
        aria-pressed={finding}
        disabled={!finding && editor.state.doc.textContent.trim() === ''}
        onClick={onFind}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4 4" />
        </svg>
        Find in entry
      </button>
    </div>
  );
}
