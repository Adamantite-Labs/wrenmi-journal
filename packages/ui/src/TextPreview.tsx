import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { AttachmentResponse, EntrySummary, Notebook, ReadMarkdownResponse } from '@wrenmi/api-contract';

import { LinkQuestion, openWebLink } from './LinkQuestion.js';
import { MarkdownFormatted } from './MarkdownFormatted.js';
import { MoveDialog } from './MoveDialog.js';

import { copyText } from './copy.js';
import { LinkContext } from './entry-link.js';
import { downloadLabel, fileKindOf } from './file-kinds.js';
import { mb } from './format.js';
import { requestSave } from './save-files.js';
import { VIEWER_ICONS, ViewerHead, ViewerTool } from './viewer-head.js';
import { T } from './terms.js';
import {
  FORMATTED_LIMIT,
  INVISIBLE,
  INVISIBLE_PATTERN,
  MATCH_LIMIT,
  TEXT_LIMIT,
  codeOf,
  entryFromMarkdown,
  findIn,
  folded,
  headOfBase64,
  isJson,
  isMarkdown,
  prettyJson,
  readText,
} from './text-preview.js';
import { ApiCallError, attachmentSaver, call, type Transport } from './transport.js';

export interface MakeEntryPlaces {
  readonly notebooks: readonly Notebook[];
  readonly entries: readonly EntrySummary[];
  readonly here: string | null;
  readonly onNewNotebook?: ((title: string) => Promise<string | null>) | undefined;
}

export interface TextFile {
  readonly blobId: string;
  readonly name: string;
  readonly mediaType: string;
}

type Formatted =
  | { readonly state: 'reading' | 'failed' }
  | { readonly state: 'read'; readonly content: readonly Record<string, unknown>[]; readonly frontMatter: string | null };

type Loaded =
  | { readonly state: 'opening' | 'missing' | 'failed' | 'binary' }
  | { readonly state: 'text'; readonly text: string; readonly cut: boolean; readonly total: number };

function withMarks(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const found of text.matchAll(INVISIBLE_PATTERN)) {
    const at = found.index;
    if (at > last) out.push(text.slice(last, at));
    const char = found[0];
    out.push(
      <span key={`${key}-${String(at)}`} className="text-mark" data-mark={codeOf(char)} title={`Invisible: ${INVISIBLE[char] ?? ''} (${codeOf(char)})`}>
        {char}
      </span>,
    );
    last = at + char.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function drawn(text: string, matches: readonly { from: number; to: number }[], current: number): ReactNode[] {
  const rows: ReactNode[] = [];
  let start = 0;
  let next = 0;
  for (const line of text.split('\n')) {
    const end = start + line.length;
    while (next < matches.length && matches[next]!.to <= start) next += 1;
    const out: ReactNode[] = [];
    let last = start;
    for (let i = next; i < matches.length && matches[i]!.from < end + 1; i += 1) {
      const from = Math.max(matches[i]!.from, start);
      const to = Math.min(matches[i]!.to, end);
      if (to <= from) continue;
      if (from > last) out.push(...withMarks(text.slice(last, from), `t${String(last)}`));
      out.push(
        <mark key={`m${String(from)}`} className={i === current ? 'current' : undefined}>
          {withMarks(text.slice(from, to), `m${String(from)}`)}
        </mark>,
      );
      last = to;
    }
    if (last < end) out.push(...withMarks(text.slice(last, end), `t${String(last)}`));
    rows.push(
      <span key={`l${String(start)}`} className="text-line">
        {out}
        {end < text.length ? '\n' : null}
      </span>,
    );
    start = end + 1;
  }
  return rows;
}

export function TextPreview({
  file,
  transport,
  onClose,
  obscured = false,
  download = true,
  makeEntry = false,
}: {
  readonly file: TextFile;
  readonly transport: Transport;
  readonly onClose: () => void;
  readonly obscured?: boolean;
  readonly download?: boolean;
  readonly makeEntry?: MakeEntryPlaces | false;
}) {
  const links = useContext(LinkContext);
  const [making, setMaking] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'opening' });
  const json = isJson(file.mediaType, file.name);
  const md = !json && isMarkdown(file.mediaType, file.name);
  const [formatted, setFormatted] = useState(json);
  const [read, setRead] = useState<Formatted | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  const findField = useRef<HTMLInputElement | null>(null);
  const pane = useRef<HTMLPreElement | null>(null);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let live = true;
    call<AttachmentResponse>(transport, 'GET', `/attachments/${file.blobId}`).then(
      (got) => {
        if (!live) return;
        const read = readText(headOfBase64(got.data), got.byteLength);
        setLoaded(read.state === 'text' ? { ...read, total: got.byteLength } : read);
      },
      (error: unknown) => {
        if (live) setLoaded({ state: error instanceof ApiCallError && error.status === 404 ? 'missing' : 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [file.blobId]);

  const pretty = useMemo(
    () => (loaded.state === 'text' && json && !loaded.cut ? prettyJson(loaded.text) : null),
    [loaded, json],
  );
  const shown = loaded.state === 'text' ? (formatted && pretty !== null ? pretty : loaded.text) : '';
  const canFormat = md && loaded.state === 'text' && !loaded.cut && loaded.total <= FORMATTED_LIMIT;
  const showFormatted = md && formatted && canFormat;

  useEffect(() => {
    if (!showFormatted || read !== null || loaded.state !== 'text') return;
    setRead({ state: 'reading' });
    call<ReadMarkdownResponse>(transport, 'POST', '/markdown/document', { markdown: loaded.text, frontMatter: true }).then(
      (reply) => setRead({ state: 'read', content: reply.content, frontMatter: reply.frontMatter ?? null }),
      () => setRead({ state: 'failed' }),
    );
  }, [showFormatted, read, loaded, transport]);
  const lines = useMemo(() => shown.replace(/\r\n?/g, '\n'), [shown]);
  const haystack = useMemo(() => folded(lines), [lines]);
  const matches = useMemo(() => (finding ? findIn(haystack, query) : []), [finding, haystack, query]);
  const at = matches.length === 0 ? -1 : ((current % matches.length) + matches.length) % matches.length;

  useEffect(() => {
    const mark = pane.current?.querySelector('mark.current');
    if (mark instanceof HTMLElement && typeof mark.scrollIntoView === 'function') mark.scrollIntoView({ block: 'center' });
  }, [at, matches]);

  const finder = useRef({ finding, obscured: obscured || link !== null || placing, md });
  finder.current = { finding, obscured: obscured || link !== null || placing, md };
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (finder.current.obscured) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        if (finder.current.md) setFormatted(false);
        setFinding(true);
        setTimeout(() => findField.current?.select(), 0);
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (finder.current.finding) setFinding(false);
      else closeRef.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const canSave = download && attachmentSaver() !== undefined;
  const canMake = makeEntry !== false && md && loaded.state === 'text' && !loaded.cut && links?.create !== undefined;

  const make = async (into: string, named?: string): Promise<void> => {
    if (loaded.state !== 'text' || links?.create === undefined || making) return;
    setPlacing(false);
    setMaking(true);
    setSaid(null);
    try {
      const { title, markdown } = entryFromMarkdown(loaded.text, file.name);
      const made = await links.create(named ?? title, into);
      if (made === null) return;
      await call(transport, 'PUT', `/entries/${made.docId}/markdown`, { markdown });
      closeRef.current();
      links.follow(made);
    } catch {
      setSaid('The entry was made, but its writing could not be put in it.');
    } finally {
      setMaking(false);
    }
  };
  const text = loaded.state === 'text' ? loaded : null;

  return createPortal(
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && closeRef.current()}>
      <div className="pdf-preview text-preview card" role="dialog" aria-modal="true" aria-label={`Preview: ${file.name}`}>
        <ViewerHead
          name={file.name}
          mediaType={file.mediaType}
          onClose={() => closeRef.current()}
          centre={
            (pretty !== null || (md && loaded.state === 'text')) && (
              <span className="text-preview-views" role="group" aria-label="Show">
                <button
                  type="button"
                  className="viewer-view"
                  aria-pressed={formatted && (pretty !== null || canFormat)}
                  disabled={md && !canFormat}
                  title={md && !canFormat ? `Shown formatted up to ${String(FORMATTED_LIMIT / 1024)} KB` : undefined}
                  onClick={() => {
                    setFormatted(true);
                    setFinding(false);
                  }}
                >
                  {VIEWER_ICONS.formatted}
                  Formatted
                </button>
                <button type="button" className="viewer-view" aria-pressed={!formatted || (md && !canFormat)} onClick={() => setFormatted(false)}>
                  {VIEWER_ICONS.written}
                  As written
                </button>
              </span>
            )
          }
          tools={
            <>
              {text !== null && (
                <>
                  <ViewerTool
                    label="Find"
                    pressed={finding}
                    onClick={() => {
                      if (finding) {
                        setFinding(false);
                        return;
                      }
                      if (md) setFormatted(false);
                      setFinding(true);
                      setTimeout(() => findField.current?.select(), 0);
                    }}
                  >
                    {VIEWER_ICONS.find}
                  </ViewerTool>
                  <ViewerTool label="Copy all" onClick={() => setSaid(copyText(shown) ? 'Copied.' : 'Nothing was copied.')}>
                    {VIEWER_ICONS.copy}
                  </ViewerTool>
                </>
              )}
              {canMake && (
                <ViewerTool label={making ? 'Making…' : 'Make an entry…'} disabled={making} onClick={() => setPlacing(true)}>
                  {VIEWER_ICONS.entry}
                </ViewerTool>
              )}
              {canSave && loaded.state !== 'missing' && (
                <ViewerTool label={downloadLabel(fileKindOf(file.mediaType, file.name))} onClick={() => requestSave({ files: [{ blobId: file.blobId, name: file.name }] })}>
                  {VIEWER_ICONS.download}
                </ViewerTool>
              )}
            </>
          }
        />
        {finding && (
          <div className="text-preview-find">
            <input
              ref={findField}
              type="search"
              aria-label="Find in file"
              placeholder="Find"
              value={query}
              autoFocus
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setCurrent(0);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                setCurrent((n) => n + (event.shiftKey ? -1 : 1));
              }}
            />
            <span className="hint" aria-live="polite">
              {query.trim() === ''
                ? ''
                : matches.length === 0
                  ? 'No matches'
                  : `${String(at + 1)} of ${String(matches.length)}${matches.length >= MATCH_LIMIT ? '+' : ''}`}
            </span>
            <ViewerTool label="Previous match" disabled={matches.length === 0} onClick={() => setCurrent((n) => n - 1)}>
              {VIEWER_ICONS.up}
            </ViewerTool>
            <ViewerTool label="Next match" disabled={matches.length === 0} onClick={() => setCurrent((n) => n + 1)}>
              {VIEWER_ICONS.down}
            </ViewerTool>
          </div>
        )}
        {said !== null && (
          <p className="hint text-preview-said" role="status">
            {said}
          </p>
        )}
        {text?.cut === true && (
          <p className="hint text-preview-cut">
            Showing the first {mb(TEXT_LIMIT)} of {mb(text.total)}.{canSave ? ' Download it to read the rest.' : ''}
          </p>
        )}
        <div className="text-preview-area">
          {loaded.state === 'opening' && <p className="hint">Opening…</p>}
          {loaded.state === 'missing' && <p className="hint">This file is missing from this {T.journal}.</p>}
          {loaded.state === 'failed' && <p className="hint">This file could not be opened.</p>}
          {loaded.state === 'binary' && (
            <p className="hint">This file is not text, so it is not shown.{canSave ? ' Download it to open it elsewhere.' : ''}</p>
          )}
          {showFormatted && read?.state === 'reading' && <p className="hint">Opening…</p>}
          {showFormatted && read?.state === 'failed' && <p className="hint">This file could not be shown formatted.</p>}
          {showFormatted && read?.state === 'read' && (
            <MarkdownFormatted content={read.content} frontMatter={read.frontMatter} label={`Formatted ${file.name}`} onLink={(href) => setLink((asking) => asking ?? href)} />
          )}
          {text !== null && !showFormatted && (
            <pre ref={pane} className="text-preview-text" tabIndex={0} aria-label={`Text of ${file.name}`}>
              {drawn(lines, matches, at)}
            </pre>
          )}
        </div>
      </div>
      {placing && makeEntry !== false && text !== null && (
        <MoveDialog
          rows={[]}
          notebooks={makeEntry.notebooks}
          entries={makeEntry.entries}
          making={{ title: entryFromMarkdown(text.text, file.name).title, here: makeEntry.here, from: file.name }}
          onMove={(into, named) => {
            if (into !== null) void make(into, named);
          }}
          onClose={() => setPlacing(false)}
          onNewNotebook={makeEntry.onNewNotebook}
        />
      )}
      {link !== null && (
        <LinkQuestion
          href={link}
          canStopAsking={false}
          onAnswer={({ open }) => {
            setLink(null);
            if (open) openWebLink(link);
          }}
        />
      )}
    </div>,
    document.body,
  );
}
