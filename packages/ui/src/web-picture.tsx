import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useSyncExternalStore } from 'react';

export interface WebPictureOptions {
  readonly onDownload?: ((src: string, alt: string | null, token: string, page: string | null) => void) | undefined;
  readonly canDownload?: (() => boolean) | undefined;
}

const working = new Set<string>();
const listeners = new Set<() => void>();

export function setWorking(token: string, busy: boolean): void {
  if (busy) working.add(token);
  else working.delete(token);
  for (const listener of listeners) listener();
}

function useWorking(token: string | null): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => token !== null && working.has(token),
  );
}

export function webPictureSrc(value: string | null): string | null {
  if (value === null || value.length > 2048) return null;
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value) ? value : null;
}

function shortAddress(src: string): { readonly site: string; readonly file: string } {
  try {
    const url = new URL(src);
    const file = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    return { site: url.hostname, file: file.length > 40 ? `${file.slice(0, 37)}…` : file };
  } catch {
    return { site: src, file: '' };
  }
}

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function WebPictureView(props: ReactNodeViewProps) {
  const src = props.node.attrs.src as string | null;
  const alt = props.node.attrs.alt as string | null;
  const pending = props.node.attrs.pending as string | null;
  const page = webPictureSrc((props.node.attrs.page as string | null | undefined) ?? null);
  const { onDownload, canDownload } = props.extension.options as WebPictureOptions;
  const busy = useWorking(pending);
  const where = src === null ? null : shortAddress(src);

  return (
    <NodeViewWrapper as="span" className="web-picture" data-web-picture="" data-drag-handle="" contentEditable={false}>
      <span className="web-picture-title">{busy ? 'Adding picture…' : 'Picture not downloaded'}</span>
      {alt !== null && alt !== '' && <span className="web-picture-alt">{alt}</span>}
      {page !== null && (
        <span className="web-picture-page" title={page}>
          From {siteOf(page)}
        </span>
      )}
      {src !== null && where !== null && (
        <span className="web-picture-src" title={src} aria-label={`Picture at ${src}`}>
          {page === null ? '' : 'Picture at '}
          {where.site}
          {where.file !== '' && <> · {where.file}</>}
        </span>
      )}
      {!busy && (
        <span className="web-picture-actions">
          {src?.startsWith('https:') === true && onDownload !== undefined && canDownload?.() !== false && (
            <button
              type="button"
              onClick={() => {
                const token = crypto.randomUUID();
                props.updateAttributes({ pending: token });
                onDownload(src, alt, token, page);
              }}
            >
              Download
            </button>
          )}
          <button type="button" onClick={() => props.deleteNode()}>
            Remove
          </button>
        </span>
      )}
    </NodeViewWrapper>
  );
}

export const WebPicture = Node.create<WebPictureOptions>({
  name: 'webPicture',
  group: 'inline',
  inline: true,
  atom: true,
  draggable: true,

  addOptions() {
    return {};
  },

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (element) => webPictureSrc(element.getAttribute('data-src')),
      },
      alt: { default: null, parseHTML: (element) => element.getAttribute('data-alt') },
      page: { default: null, parseHTML: (element) => webPictureSrc(element.getAttribute('data-page')) },
      pending: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-pending'),
        renderHTML: () => ({}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-web-picture]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({
        'data-web-picture': '',
        'data-src': HTMLAttributes.src,
        'data-alt': HTMLAttributes.alt,
        'data-page': HTMLAttributes.page,
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(WebPictureView);
  },
});
