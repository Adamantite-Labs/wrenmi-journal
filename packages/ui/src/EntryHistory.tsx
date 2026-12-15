import { dayText } from './dates.js';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type { EntryDetail, EntryVersionDetail, EntryVersionList, EntryVersionSummary, VersionChanges, VersionReason } from '@wrenmi/api-contract';

import { dateTime, size } from './format.js';
import { T } from './terms.js';
import { call, type Transport } from './transport.js';

const REASONS: Readonly<Record<VersionReason, string>> = {
  session: 'Before you wrote',
  restore: 'Before a restore',
  import: 'Before an import replaced it',
  markdown: 'Before a Markdown edit',
};

type ChangedValue = VersionChanges['fields'][number]['before'];

function valueWords(value: ChangedValue): string {
  if (value === null) return 'empty';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return dayText(value);
    }
    return value.length > 40 ? `${value.slice(0, 39)}…` : value;
  }
  const place = value as Record<string, string | number | undefined>;
  const named = place.name ?? place.locality ?? place.conditions;
  if (typeof named === 'string') return named;
  if (typeof place.temperatureC === 'number') return `${String(place.temperatureC)} °C`;
  return 'a place';
}

const KINDS = [
  ['link', 'a link', 'links'],
  ['picture', 'a picture', 'pictures'],
  ['file', 'a file', 'files'],
  ['recording', 'a recording', 'recordings'],
] as const;

type Counts = NonNullable<VersionChanges['text']>['added'];

function kindsSaid(counts: Counts, verb: 'added' | 'removed'): string[] {
  return KINDS.filter(([kind]) => counts[kind] > 0).map(([kind, one, many]) =>
    counts[kind] === 1 ? `${verb} ${one}` : `${verb} ${String(counts[kind])} ${many}`,
  );
}

const SAID_MAX = 3;

export function changesLine(changes: VersionChanges | undefined): string | null {
  if (changes === undefined) return null;
  const parts: string[] = [];
  if (changes.title === true) parts.push('the title');
  const text = changes.text;
  if (text !== undefined) {
    if (text.quote !== undefined) parts.push(`${text.quote.kind} “${text.quote.text}”`);
    else if (text.words !== null && text.words > 0) parts.push(text.words === 1 ? '1 word' : `${String(text.words)} words`);
    parts.push(...kindsSaid(text.added, 'added'), ...kindsSaid(text.removed, 'removed'));
    if (text.formatting) parts.push('the formatting');
  }
  if (changes.words && parts.length === 0) parts.push('the words');
  parts.push(
    ...changes.fields.map((f) => `${f.name ?? `a field no longer in this ${T.journal}`}: ${valueWords(f.before)} → ${valueWords(f.after)}`),
    ...(changes.icon ? ['the icon'] : []),
    ...(changes.notes === true ? ['a note'] : []),
  );
  if (parts.length === 0) return 'Nothing you can see changed after it';
  const said = parts.length > SAID_MAX ? `${parts.slice(0, SAID_MAX).join(', ')} and more` : parts.join(', ');
  return `Changed after it: ${said}`;
}

export function dayGroup(takenAt: number, now: number = Date.now()): 'Today' | 'Earlier' {
  return new Date(takenAt).toDateString() === new Date(now).toDateString() ? 'Today' : 'Earlier';
}

export function levelWith(top: number, from: readonly number[], to: readonly number[]): number {
  let k = 0;
  while (k < from.length - 2 && from[k + 1]! <= top) k += 1;
  const span = from[k + 1]! - from[k]!;
  const t = span <= 0 ? 0 : Math.min(1, Math.max(0, (top - from[k]!) / span));
  return to[k]! + t * (to[k + 1]! - to[k]!);
}

const topsOf = (box: HTMLElement): number[] => Array.from(box.children, (line) => (line as HTMLElement).offsetTop);

function Side({
  lines,
  mark,
  label,
  box,
  onScroll,
}: {
  lines: EntryVersionDetail['compared']['was'];
  mark: 'removed' | 'added';
  label: string;
  box: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}) {
  return (
    <div ref={box} className="entry-history-text" role="group" aria-label={label} onScroll={onScroll}>
      {lines.map((line, at) => (
        <div key={at} className="entry-history-line">
          {line.length === 0
            ? '\u00a0'
            : line.map((segment, i) =>
                segment.changed ? (
                  <mark key={i} className={mark} data-testid={`history-${mark}`}>
                    {segment.text}
                  </mark>
                ) : (
                  <span key={i}>{segment.text}</span>
                ),
              )}
        </div>
      ))}
    </div>
  );
}

export function EntryHistory({
  transport,
  docId,
  onRestored,
  onClose,
  reading = false,
}: {
  transport: Transport;
  docId: string;
  reading?: boolean;
  onRestored: (entry: EntryDetail) => void;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<readonly EntryVersionSummary[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [detail, setDetail] = useState<EntryVersionDetail | null>(null);
  const [forgetting, setForgetting] = useState<'one' | 'all' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasBox = useRef<HTMLDivElement>(null);
  const nowBox = useRef<HTMLDivElement>(null);
  const placed = useRef<{ side: 'was' | 'now'; top: number } | null>(null);

  const follow = (side: 'was' | 'now'): void => {
    const [mine, theirs] = side === 'was' ? [wasBox.current, nowBox.current] : [nowBox.current, wasBox.current];
    if (mine === null || theirs === null || detail === null) return;
    const echo = placed.current;
    if (echo !== null && echo.side === side && Math.abs(echo.top - mine.scrollTop) < 2) {
      placed.current = null;
      return;
    }
    const mineMax = mine.scrollHeight - mine.clientHeight;
    const theirsMax = theirs.scrollHeight - theirs.clientHeight;
    let top: number;
    if (mine.scrollTop >= mineMax - 1) top = theirsMax;
    else {
      const mineTops = topsOf(mine);
      const theirTops = topsOf(theirs);
      const [me, them] = side === 'was' ? ([0, 1] as const) : ([1, 0] as const);
      const from = [0, ...detail.compared.pairs.map((pair) => mineTops[pair[me]] ?? 0), mine.scrollHeight];
      const to = [0, ...detail.compared.pairs.map((pair) => theirTops[pair[them]] ?? 0), theirs.scrollHeight];
      top = Math.min(theirsMax, Math.max(0, levelWith(mine.scrollTop, from, to)));
    }
    if (Math.abs(theirs.scrollTop - top) < 1) return;
    placed.current = { side: side === 'was' ? 'now' : 'was', top };
    theirs.scrollTop = top;
  };

  const load = useCallback(async () => {
    const got = await call<EntryVersionList>(transport, 'GET', `/entries/${docId}/versions`);
    setVersions(got.versions);
    setChosen((current) => current ?? got.versions[0]?.versionId ?? null);
  }, [transport, docId]);

  useEffect(() => {
    closeButton.current?.focus();
    load().catch(() => setFailed('The earlier versions could not be read.'));
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (chosen === null) {
      setDetail(null);
      return;
    }
    let live = true;
    setDetail(null);
    call<EntryVersionDetail>(transport, 'GET', `/entries/${docId}/versions/${chosen}`)
      .then((got) => live && setDetail(got))
      .catch(() => live && setFailed('That version could not be read.'));
    return () => {
      live = false;
    };
  }, [transport, docId, chosen]);

  const restore = async (): Promise<void> => {
    if (chosen === null) return;
    try {
      const restored = await call<EntryDetail>(transport, 'POST', `/entries/${docId}/versions/${chosen}/restore`);
      onRestored(restored);
    } catch {
      setFailed('The version could not be put back. The entry is as it was.');
    }
  };

  const forget = async (): Promise<void> => {
    try {
      if (forgetting === 'one' && chosen !== null) await call(transport, 'DELETE', `/entries/${docId}/versions/${chosen}`);
      else await call(transport, 'DELETE', `/entries/${docId}/versions`);
      setForgetting(null);
      setChosen(null);
      await load();
    } catch {
      setFailed(forgetting === 'one' ? 'That version could not be forgotten.' : 'The earlier versions could not be forgotten.');
    }
  };

  const groups = (['Today', 'Earlier'] as const)
    .map((name) => ({ name, versions: (versions ?? []).filter((v) => dayGroup(v.takenAt) === name) }))
    .filter((group) => group.versions.length > 0);

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ingest-prompt card entry-history" role="dialog" aria-modal="true" aria-label="Earlier versions">
        <header className="entry-history-head">
          <h2>Earlier versions</h2>
          <p className="hint">
            Kept before each time you wrote in this entry: the last 20, or every one from the last 30 days.
          </p>
        </header>

        {reading && (
          <p className="entry-history-reading" role="note">
            Reading mode is on. You can look at versions but not restore or remove them. Switch to editing in the entry to
            change them.
          </p>
        )}

        {failed !== null && (
          <p className="save-state failed" role="alert">
            {failed}
          </p>
        )}

        {versions !== null && versions.length === 0 ? (
          <p className="entry-history-empty">No earlier versions of this entry are kept.</p>
        ) : (
          <div className="entry-history-body">
            <div className="entry-history-list" role="list" aria-label="Versions">
              {groups.map((group) => (
                <section key={group.name} role="listitem" className="entry-history-group" aria-label={group.name}>
                  <h3 className="entry-history-group-name">{group.name}</h3>
                  <ul>
                    {group.versions.map((version) => (
                      <li key={version.versionId}>
                        <button
                          type="button"
                          className={version.versionId === chosen ? 'chosen' : ''}
                          aria-pressed={version.versionId === chosen}
                          onClick={() => setChosen(version.versionId)}
                        >
                          <span className="entry-history-when">{dateTime(version.takenAt)}</span>
                          <span className="hint">
                            {REASONS[version.reason]} · {size(version.byteLength)}
                          </span>
                          {changesLine(version.changes) !== null && (
                            <span className="hint entry-history-changed">{changesLine(version.changes)}</span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>

            <section className="entry-history-compare" aria-label="This version beside the entry now">
              {detail === null ? (
                <p className="hint">Reading…</p>
              ) : (
                <div className="entry-history-sides">
                  <div className="entry-history-side">
                    <h3>This version</h3>
                    <p className="hint">{dateTime(detail.takenAt)}</p>
                    <Side lines={detail.compared.was} mark="removed" label="This version's text" box={wasBox} onScroll={() => follow('was')} />
                  </div>
                  <div className="entry-history-side">
                    <h3>Now</h3>
                    <p className="hint">Current version</p>
                    <Side lines={detail.compared.now} mark="added" label="The entry's text now" box={nowBox} onScroll={() => follow('now')} />
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        <footer className="entry-history-foot">
          {forgetting !== null ? (
            <div
              className="entry-history-confirm"
              role="group"
              aria-label={forgetting === 'one' ? 'Forget this version' : 'Forget all earlier versions'}
            >
              <p>
                {forgetting === 'one'
                  ? 'Forget this version? The entry and its other versions stay as they are. This cannot be undone.'
                  : 'Forget every earlier version of this entry? The entry stays as it is now. This cannot be undone.'}
              </p>
              <button type="button" className="danger" onClick={() => void forget()}>
                {forgetting === 'one' ? 'Forget it' : 'Forget them'}
              </button>
              <button type="button" className="secondary" onClick={() => setForgetting(null)}>
                {forgetting === 'one' ? 'Keep it' : 'Keep them'}
              </button>
            </div>
          ) : (
            <>
              {versions !== null && versions.length > 0 && (
                <button type="button" className="secondary" disabled={reading} onClick={() => setForgetting('all')}>
                  Forget all earlier versions
                </button>
              )}
              {chosen !== null && (
                <button type="button" className="secondary" disabled={reading} onClick={() => setForgetting('one')}>
                  Forget this version
                </button>
              )}
              <span className="hint entry-history-safe">
                {chosen !== null && !reading && 'What the entry says now is kept as a version too, so a restore can be undone.'}
              </span>
              <button type="button" onClick={() => void restore()} disabled={reading || chosen === null || detail === null}>
                Restore this version
              </button>
              <button ref={closeButton} type="button" className="emphasis" onClick={onClose}>
                Close
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
