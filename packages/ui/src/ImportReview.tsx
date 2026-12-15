import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  FieldDefinition,
  ImportResponse,
  ImportPreviewResponse,
  ImportReviewAttachmentResponse,
  ListFieldsResponse,
  ReviewAttachment,
  ReviewEntry,
  ReviewField,
  ReviewFieldChoice,
  ReviewTag,
} from '@wrenmi/api-contract';

import {
  buildTree,
  defaultPictures,
  defaultResolutions,
  defaultSelection,
  entryKey,
  estimate,
  isNew,
  newestOf,
  notebookState,
  openOnChanges,
  picturesInOrder,
  requestOf,
  toggleKey,
  toggleNotebook,
  visibleAttachments,
  type Preview,
  type Resolution,
  type ReviewNode,
} from './import-selection.js';
import { kindOf } from './ManageAttachments.js';
import { indentOf } from './indent.js';
import { PIN_WORDS } from './pin-words.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { count, dateTime, size } from './format.js';
import { TYPE_LABELS } from './fields.js';
import { T } from './terms.js';
import { WorkModal } from './WorkModal.js';
import { ApiCallError, call, type Transport } from './transport.js';

export const PICTURES_PER_PAGE = 20;

export function ImportReview({
  transport,
  name,
  preview,
  onDone,
  onCancel,
  onGone,
  onFailed,
}: {
  transport: Transport;
  name: string;
  preview: Preview;
  onDone: (report: ImportResponse) => void;
  onCancel: () => void;
  onGone: () => void;
  onFailed: (reason: string | null) => void;
}) {
  const tree = useMemo(() => buildTree(preview), [preview]);
  const [chosen, setChosen] = useState(() => defaultSelection(tree));
  const [pictures, setPictures] = useState(() => defaultPictures(preview));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => openOnChanges(preview));
  const [resolutions, setResolutions] = useState<ReadonlyMap<string, Resolution>>(() => defaultResolutions(preview));
  const [newest, setNewest] = useState(true);
  const [step, setStep] = useState<Step>('entries');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const [fieldChoices, setFieldChoices] = useState<ReadonlyMap<string, ReviewFieldChoice>>(() => defaultFieldChoices(preview.fields));
  const [leftTags, setLeftTags] = useState<ReadonlySet<string>>(() => new Set());
  const [ownFields, setOwnFields] = useState<readonly FieldDefinition[]>([]);
  useEffect(() => {
    if (preview.fields.length === 0) return;
    void call<ListFieldsResponse>(transport, 'GET', '/fields')
      .then((got) => setOwnFields(got.fields))
      .catch(() => undefined);
  }, [transport, preview.fields.length]);

  const shown = visibleAttachments(preview, chosen, resolutions);
  const cost = estimate(preview, chosen, pictures, resolutions);
  const steps: readonly Step[] = [
    'entries',
    ...(preview.fields.some((f) => f.entries > 0) ? (['fields'] as const) : []),
    ...(preview.tags.length > 0 ? (['tags'] as const) : []),
    ...(preview.attachments.length > 0 ? (['pictures'] as const) : []),
  ];
  const at = Math.max(0, steps.indexOf(step));
  const next = steps[at + 1];
  const previous = at > 0 ? steps[at - 1] : undefined;

  useEffect(() => {
    dialog.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      onDone(
        await call<ImportResponse>(transport, 'POST', '/vault/import', {
          reviewId: preview.reviewId,
          ...requestOf(preview, chosen, pictures, resolutions),
          ...(fieldChoices.size === 0 ? {} : { fields: Object.fromEntries(fieldChoices) }),
          ...(leftTags.size === 0 ? {} : { leaveOutTags: [...leftTags] }),
        }),
      );
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiCallError && error.code === 'IMPORT_REVIEW_GONE') {
        onGone();
        return;
      }
      onFailed(
        error instanceof ApiCallError && error.code === 'IMPORT_TOO_LARGE'
          ? `What you selected no longer fits in this ${T.journal}. Leave more out and try again.`
          : error instanceof ApiCallError && error.code === 'FIELD_REFUSED'
            ? 'A field you chose to put values into has changed. Go back to Fields and choose again.'
            : null,
      );
    }
  };

  const newEntries = preview.entries.filter(isNew).length;
  const changed = preview.entries.filter((e) => e.changed);
  const hereEntries = preview.entries.filter((e) => e.alreadyHere).length;
  const allSame = changed.every((e) => (resolutions.get(e.id) ?? 'keep') === (resolutions.get(changed[0]?.id ?? '') ?? 'keep'))
    ? (resolutions.get(changed[0]?.id ?? '') ?? 'keep')
    : '';
  const forAll = newest ? 'newest' : allSame;
  const rows = {
    chosen,
    open,
    resolutions,
    onToggleOpen: (id: string) => setOpen(toggleKey(id, open)),
    onChoose: setChosen,
    onResolve: (id: string, to: Resolution) => {
      setNewest(false);
      setResolutions(new Map(resolutions).set(id, to));
    },
  };

  return (
    <div className="scrim">
      <div
        ref={dialog}
        tabIndex={-1}
        className="ingest-prompt card password-confirm import-review"
        role="dialog"
        aria-modal="true"
        aria-label="Review import"
      >
        <div className="password-confirm-head">
          <span className="password-confirm-mark" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="26"
              height="26"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v11" />
              <path d="M7.5 9.5 12 14l4.5-4.5" />
              <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
            </svg>
          </span>
          <h2 className="confirm-title">Review import</h2>
          <p className="hint">
            Review what will be imported from <strong className="import-review-name">{name}</strong>. Nothing
            will change until you confirm the import.
          </p>
          {steps.length > 1 && (
            <p className="import-review-step" aria-live="polite">
              Step {at + 1} of {steps.length} · {STEP_NAMES[step]}
            </p>
          )}
        </div>

        {step === 'entries' ? (
          <section aria-label="Entries">
            <p className="hint import-review-summary">
              {count(newEntries)} new {newEntries === 1 ? 'entry' : 'entries'}
              {changed.length > 0 && ` · ${count(changed.length)} ${changed.length === 1 ? 'conflict' : 'conflicts'}`}
              {hereEntries > 0 && ` · ${count(hereEntries)} already here`}
            </p>
            <p className="hint">
              New entries go into a new notebook, “Imported from {FROM[preview.source ?? 'wrenmi']}” and today’s
              date, with their own notebooks inside it.
            </p>
            {preview.unchecked !== undefined && (
              <p className="hint import-unchecked" role="note" aria-label="Version not checked">
                This file is {preview.unchecked.format}, version {preview.unchecked.version}, which {T.App} has not
                been tested with. Look through what is listed here before you import it.
              </p>
            )}
            <FormattingReport entries={preview.entries} leftOut={preview.leftOut} joplin={preview.joplinLeftOut} source={preview.source} />
            {changed.length > 0 && (
              <div className="import-changed" role="note">
                <p>
                  <strong>
                    {count(changed.length)} {changed.length === 1 ? 'entry has' : 'entries have'} different versions
                  </strong>
                  <br />
                  Choose which version to keep.
                </p>
                <label className="import-changed-all">
                  <span>Apply to all conflicts</span>
                  <select
                    value={forAll}
                    onChange={(event) => {
                      const to = event.currentTarget.value as Resolution | 'newest';
                      setNewest(to === 'newest');
                      setResolutions(new Map(changed.map((e) => [e.id, to === 'newest' ? newestOf(e) : to])));
                    }}
                  >
                    {forAll === '' && <option value="">Mixed</option>}
                    <option value="newest">Keep newest version</option>
                    <ResolutionOptions />
                  </select>
                </label>
              </div>
            )}
            <div className="row import-review-bulk">
              <button type="button" className="link" onClick={() => setChosen(defaultSelection(tree))}>
                Select all
              </button>
              <button type="button" className="link" onClick={() => setChosen(new Set())}>
                Select none
              </button>
            </div>
            <ul className="import-tree" role="tree" aria-label="What this file holds">
              {tree.map((node) => (
                <TreeRow
                  key={node.kind === 'notebook' ? node.notebook.id : node.entry.id}
                  node={node}
                  depth={0}
                  rows={rows}
                />
              ))}
            </ul>
          </section>
        ) : step === 'fields' ? (
          <ReviewFields fields={preview.fields} own={ownFields} choices={fieldChoices} onChange={setFieldChoices} />
        ) : step === 'tags' ? (
          <ReviewTags tags={preview.tags} left={leftTags} onChange={setLeftTags} />
        ) : (
          <Pictures
            transport={transport}
            reviewId={preview.reviewId}
            shown={shown}
            pictures={pictures}
            onChange={setPictures}
          />
        )}

        <CostLine cost={cost} />

        <div className="password-confirm-actions">
          {previous === undefined ? (
            <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          ) : (
            <button type="button" className="secondary" disabled={busy} onClick={() => setStep(previous)}>
              Back
            </button>
          )}
          {next !== undefined ? (
            <button type="button" className="emphasis" onClick={() => setStep(next)}>
              Next: {STEP_NAMES[next].toLocaleLowerCase()}
            </button>
          ) : (
            <button
              type="button"
              className="emphasis"
              disabled={busy || !cost.fits || cost.empty}
              onClick={() => void run()}
            >
              {busy ? 'Importing…' : 'Import'}
            </button>
          )}
        </div>
      </div>
      {busy && (
        <WorkModal
          work={{
            title: 'Importing',
            lead: `${T.App} is bringing what you selected into this ${T.journal}. A large import can take a few minutes.`,
            steps: ['Adding entries, notebooks and images'],
            step: 0,
            ifInterrupted:
              'If something stops it anyway, import the same file again: what is already here is not ' +
              'added twice, and the rest comes in.',
          }}
        />
      )}
    </div>
  );
}

const FROM: Readonly<Record<NonNullable<ImportPreviewResponse['source']>, string>> = {
  wrenmi: T.App,
  dayone: 'Day One',
  obsidian: 'Obsidian',
  joplin: 'Joplin',
  markdown: 'Markdown',
};

type Step = 'entries' | 'fields' | 'tags' | 'pictures';

const STEP_NAMES: Readonly<Record<Step, string>> = { entries: 'Entries', fields: 'Fields', tags: 'Tags', pictures: 'Images' };

export function defaultFieldChoices(fields: readonly ReviewField[]): Map<string, ReviewFieldChoice> {
  return new Map(
    fields.map((f): [string, ReviewFieldChoice] => [
      f.id,
      f.pins ? { kind: 'pin' } : f.match === null ? { kind: 'new' } : { kind: 'into', fieldId: f.match.fieldId },
    ]),
  );
}

function ReviewFields({
  fields,
  own,
  choices,
  onChange,
}: {
  fields: readonly ReviewField[];
  own: readonly FieldDefinition[];
  choices: ReadonlyMap<string, ReviewFieldChoice>;
  onChange: (next: Map<string, ReviewFieldChoice>) => void;
}) {
  const used = fields.filter((f) => f.entries > 0);
  const left = used.filter((f) => choices.get(f.id)?.kind === 'leave').length;
  return (
    <section aria-label="Fields">
      <p className="hint import-review-summary">
        The entries hold {count(used.length)} {used.length === 1 ? 'kind' : 'kinds'} of detail. Choose where each one goes.
      </p>
      <ul className="import-fields">
        {used.map((field) => {
          const choice = choices.get(field.id) ?? { kind: 'new' };
          const sameType = own.filter((f) => f.type === field.type);
          const value = choice.kind === 'into' ? `into:${choice.fieldId}` : choice.kind;
          return (
            <li key={field.id} className="import-field">
              <span className="import-field-name">
                <span className="choice-label">{field.name}</span>
                <span className="hint">
                  {TYPE_LABELS[field.type]} · {count(field.entries)} {field.entries === 1 ? 'entry' : 'entries'}
                </span>
              </span>
              <select
                aria-label={`Where ${field.name} goes`}
                value={value}
                onChange={(event) => {
                  const picked = event.currentTarget.value;
                  const next: ReviewFieldChoice = picked.startsWith('into:')
                    ? { kind: 'into', fieldId: picked.slice('into:'.length) }
                    : picked === 'leave'
                      ? { kind: 'leave' }
                      : picked === 'pin'
                        ? { kind: 'pin' }
                        : { kind: 'new' };
                  onChange(new Map(choices).set(field.id, next));
                }}
              >
                {field.pins ? (
                  <option value="pin">{PIN_WORDS.Pin} these entries</option>
                ) : (
                  <>
                    {field.match?.same !== true && <option value="new">New field “{field.name}”</option>}
                    {sameType.map((f) => (
                      <option key={f.fieldId} value={`into:${f.fieldId}`}>
                        {field.match?.same === true && f.fieldId === field.match.fieldId ? `Field “${f.name}”, as before` : `Into my field “${f.name}”`}
                      </option>
                    ))}
                  </>
                )}
                <option value="leave">Leave out</option>
              </select>
            </li>
          );
        })}
      </ul>
      {left > 0 && (
        <p className="hint" role="note">
          {left === 1 ? 'One kind of detail is' : `${count(left)} kinds of detail are`} left out: those values are not added to the entries.
        </p>
      )}
    </section>
  );
}

function ReviewTags({
  tags,
  left,
  onChange,
}: {
  tags: readonly ReviewTag[];
  left: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const noise = tags.filter((t) => t.noise);
  const noiseKept = noise.filter((t) => !left.has(t.name));
  const toggle = (name: string): void => {
    const next = new Set(left);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };
  return (
    <section aria-label="Tags">
      <p className="hint import-review-summary">
        The entries bring {count(tags.length)} {tags.length === 1 ? 'tag' : 'tags'} this {T.journal} does not have. Untick one to
        leave it out: its entries still come in.
      </p>
      {noise.length > 0 && (
        <div className="import-tags-noise" role="note">
          <span>
            {noise.length === 1 ? 'One looks' : `${count(noise.length)} look`} like a colour code or a number, not a word.
          </span>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const next = new Set(left);
              for (const t of noise) {
                if (noiseKept.length > 0) next.add(t.name);
                else next.delete(t.name);
              }
              onChange(next);
            }}
          >
            {noiseKept.length > 0 ? (noise.length === 1 ? 'Leave it out' : 'Leave them out') : noise.length === 1 ? 'Bring it' : 'Bring them'}
          </button>
        </div>
      )}
      <ul className="import-fields">
        {tags.map((tag) => (
          <li key={tag.name} className="import-field">
            <label className="import-tag">
              <input type="checkbox" checked={!left.has(tag.name)} onChange={() => toggle(tag.name)} />
              <span className="import-field-name">
                <span className="choice-label">{tag.name}</span>
                <span className="hint">
                  {count(tag.entries)} {tag.entries === 1 ? 'entry' : 'entries'}
                  {tag.noise ? (/^\d+$/u.test(tag.name) ? ' · Only digits' : ' · Looks like a colour code') : ''}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {left.size > 0 && (
        <p className="hint" role="note">
          {left.size === 1 ? 'One tag is' : `${count(left.size)} tags are`} left out: the entries come in without {left.size === 1 ? 'it' : 'them'}.
        </p>
      )}
    </section>
  );
}

function TriBox({
  state,
  label,
  onChange,
}: {
  state: 'all' | 'some' | 'none';
  label: string;
  onChange: () => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={box} type="checkbox" aria-label={label} checked={state === 'all'} onChange={onChange} />;
}

const AlreadyHere = () => <span className="import-here">Already here</span>;

function ChangedWhen({ entry }: { entry: ReviewEntry }) {
  const here = entry.hereUpdatedAt;
  const [verdict, tone] =
    here === null || here === entry.updatedAt
      ? ['Imported version, edited at the same time', '']
      : entry.updatedAt > here
        ? ['Imported version is newer', ' newer']
        : ['Imported version is older', ' older'];
  return (
    <>
      <span className="import-tree-was">
        <span className={`import-changed-note${tone}`}>{verdict}</span> · edited{' '}
        <span className="import-when">{dateTime(entry.updatedAt)}</span>
      </span>
      {((here !== null && here !== entry.updatedAt) || entry.hereTitle !== null) && (
        <span className="import-tree-was">
          Current version
          {here !== null && here !== entry.updatedAt && (
            <>
              {': edited '}
              <span className="import-when">{dateTime(here)}</span>
            </>
          )}
          {entry.hereTitle !== null && ` · titled “${entry.hereTitle === '' ? 'Untitled' : entry.hereTitle}”`}
        </span>
      )}
    </>
  );
}

function ResolutionOptions() {
  return (
    <>
      <option value="keep">Keep current version</option>
      <option value="replace">Use imported version</option>
      <option value="copy">Keep both versions</option>
    </>
  );
}

interface Rows {
  readonly chosen: ReadonlySet<string>;
  readonly open: ReadonlySet<string>;
  readonly resolutions: ReadonlyMap<string, Resolution>;
  readonly onToggleOpen: (id: string) => void;
  readonly onChoose: (next: Set<string>) => void;
  readonly onResolve: (id: string, to: Resolution) => void;
}

function TreeRow({ node, depth, rows }: { node: ReviewNode; depth: number; rows: Rows }) {
  const { chosen, open, onToggleOpen, onChoose } = rows;
  const indent = { paddingInlineStart: `calc(${String(indentOf(depth))} * var(--s-6))` };

  if (node.kind === 'entry' && node.entry.changed) {
    const { entry } = node;
    const title = entry.title === '' ? 'Untitled' : entry.title;
    return (
      <li role="treeitem" aria-selected={(rows.resolutions.get(entry.id) ?? 'keep') !== 'keep'}>
        <div className="import-tree-row changed" style={indent}>
          <span className="import-tree-twisty" aria-hidden="true" />
          <span className="import-tree-nobox" aria-hidden="true" />
          <span className="import-tree-mark">
            <EntryIcon />
          </span>
          <span className="import-tree-name">
            <span className="import-tree-title">{title}</span>
            <ChangedWhen entry={entry} />
            <select
              className="import-resolve"
              aria-label={`What to do with ${title}`}
              value={rows.resolutions.get(entry.id) ?? 'keep'}
              onChange={(event) => rows.onResolve(entry.id, event.currentTarget.value as Resolution)}
            >
              <ResolutionOptions />
            </select>
          </span>
        </div>
      </li>
    );
  }

  if (node.kind === 'entry') {
    const { entry } = node;
    return (
      <li role="treeitem" aria-selected={!entry.alreadyHere && chosen.has(entryKey(entry.id))}>
        <div className={`import-tree-row${entry.alreadyHere ? ' here' : ''}`} style={indent}>
          <span className="import-tree-twisty" aria-hidden="true" />
          {entry.alreadyHere ? (
            <span className="import-tree-nobox" aria-hidden="true" />
          ) : (
            <input
              type="checkbox"
              aria-label={entry.title === '' ? 'Untitled' : entry.title}
              checked={chosen.has(entryKey(entry.id))}
              onChange={() => onChoose(toggleKey(entryKey(entry.id), chosen))}
            />
          )}
          <span className="import-tree-mark">
            <EntryIcon />
          </span>
          <span className="import-tree-name">{entry.title === '' ? 'Untitled' : entry.title}</span>
          {entry.trashed && <span className="import-tree-note">In the trash</span>}
          {entry.alreadyHere ? <AlreadyHere /> : <span className="import-tree-size">{size(entry.byteLength)}</span>}
        </div>
      </li>
    );
  }

  const { notebook, children } = node;
  const expanded = open.has(notebook.id);
  const state = notebookState(node, chosen);
  const selectable = node.leaves.length > 0;
  const entries = countEntries(children);
  const holdsEntries = entries.fresh + entries.other > 0;
  return (
    <li role="treeitem" aria-expanded={children.length > 0 ? expanded : undefined} aria-selected={state !== 'none'}>
      <div className={`import-tree-row notebook${selectable ? '' : ' here'}`} style={indent}>
        {children.length > 0 ? (
          <button
            type="button"
            className="import-tree-twisty"
            aria-label={`${expanded ? 'Close' : 'Open'} ${notebook.title}`}
            onClick={() => onToggleOpen(notebook.id)}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d={expanded ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} />
            </svg>
          </button>
        ) : (
          <span className="import-tree-twisty" aria-hidden="true" />
        )}
        {selectable ? (
          <TriBox state={state} label={notebook.title} onChange={() => onChoose(toggleNotebook(node, chosen))} />
        ) : (
          <span className="import-tree-nobox" aria-hidden="true" />
        )}
        <span className="import-tree-mark">
          <NotebookIcon />
        </span>
        <span className="import-tree-name">{notebook.title}</span>
        {selectable ? (
          <span className="import-tree-size">
            {entries.fresh > 0
              ? `${count(entries.fresh)} ${entries.fresh === 1 ? 'entry' : 'entries'}`
              : holdsEntries
                ? 'Nothing new'
                : 'Empty'}
          </span>
        ) : (
          <AlreadyHere />
        )}
      </div>
      {expanded && (
        <ul role="group">
          {children.map((child) => (
            <TreeRow
              key={child.kind === 'notebook' ? child.notebook.id : child.entry.id}
              node={child}
              depth={depth + 1}
              rows={rows}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function countEntries(nodes: readonly ReviewNode[]): { fresh: number; other: number } {
  let fresh = 0;
  let other = 0;
  for (const node of nodes) {
    if (node.kind === 'entry') {
      if (isNew(node.entry)) fresh++;
      else other++;
    } else {
      const below = countEntries(node.children);
      fresh += below.fresh;
      other += below.other;
    }
  }
  return { fresh, other };
}

function Pictures({
  transport,
  reviewId,
  shown,
  pictures,
  onChange,
}: {
  transport: Transport;
  reviewId: string;
  shown: readonly ReviewAttachment[];
  pictures: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(shown.length / PICTURES_PER_PAGE));
  const at = Math.min(page, pages - 1);
  const ordered = picturesInOrder(shown);
  const onPage = ordered.slice(at * PICTURES_PER_PAGE, (at + 1) * PICTURES_PER_PAGE);
  const choosable = shown.filter((a) => a.state === 'new');

  const setMany = (items: readonly ReviewAttachment[], on: boolean): void => {
    const next = new Set(pictures);
    for (const item of items) {
      if (on) next.add(item.id);
      else next.delete(item.id);
    }
    onChange(next);
  };

  if (shown.length === 0) {
    return (
      <section aria-label="Images">
        <p className="hint import-review-summary">The entries you selected show no images.</p>
      </section>
    );
  }

  return (
    <section aria-label="Images">
      <p className="hint import-review-summary">
        {count(shown.length)} {shown.length === 1 ? 'image' : 'images'} in this import
        {shown.some((a) => a.state === 'already-here') && ', including those already here'}. Images you
        leave out become placeholders.
      </p>
      <div className="row import-review-bulk">
        <button type="button" className="link" onClick={() => setMany(choosable, true)}>
          Select all
        </button>
        <button type="button" className="link" onClick={() => setMany(choosable, false)}>
          Select none
        </button>
        <span className="hint">
          {count(at * PICTURES_PER_PAGE + 1)}–{count(at * PICTURES_PER_PAGE + onPage.length)} of{' '}
          {count(shown.length)}
        </span>
      </div>
      <ul className="attachment-list import-pictures">
        {onPage.map((item) => (
          <li key={item.id} className={item.state === 'new' && pictures.has(item.id) ? 'selected' : ''}>
            <label>
              {item.state === 'new' ? (
                <input
                  type="checkbox"
                  checked={pictures.has(item.id)}
                  onChange={() => onChange(toggleKey(item.id, pictures))}
                />
              ) : (
                <span className="import-tree-nobox" aria-hidden="true" />
              )}
              <Thumb transport={transport} reviewId={reviewId} item={item} />
              <span className="attachment-size">{size(item.byteLength)}</span>
              <span className="attachment-what">
                {item.mediaType === '' ? 'File' : kindOf(item.mediaType)}
                {' · '}
                {item.entries.length === 0
                  ? 'For an entry already here'
                  : `In ${count(item.entries.length)} ${item.entries.length === 1 ? 'entry' : 'entries'}`}
              </span>
              {item.state === 'already-here' && <AlreadyHere />}
              {item.state === 'missing' && <span className="import-tree-note">Not in the export</span>}
              {item.state === 'too-large' && (
                <span className="warn import-tree-note">Too large for this {T.journal}</span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {pages > 1 && (
        <nav className="row attachment-pager" aria-label="Pages">
          <button type="button" className="secondary" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Previous
          </button>
          <span className="hint">
            Page {count(at + 1)} of {count(pages)}
          </span>
          <button type="button" className="secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

function Thumb({ transport, reviewId, item }: { transport: Transport; reviewId: string; item: ReviewAttachment }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (item.state === 'missing' || !item.mediaType.startsWith('image/')) return;
    let live = true;
    let made: string | null = null;
    void call<ImportReviewAttachmentResponse>(
      transport,
      'GET',
      `/vault/import/review/${reviewId}/attachments/${item.id}`,
    )
      .then((got) => {
        if (!live) return;
        const bytes = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
        made = URL.createObjectURL(new Blob([bytes], { type: got.mediaType }));
        setUrl(made);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [transport, reviewId, item.id, item.state, item.mediaType]);

  return (
    <span className="import-thumb" aria-hidden="true">
      {url !== null && !failed ? <img src={url} alt="" onError={() => setFailed(true)} /> : null}
    </span>
  );
}

function CostLine({ cost }: { cost: ReturnType<typeof estimate> }) {
  const share = cost.roomBytes === 0 ? 1 : Math.min(1, cost.totalBytes / cost.roomBytes);
  return (
    <div className={`import-cost ${cost.fits ? 'fits' : 'over'}`}>
      <p className="import-cost-line">
        <strong>
          {count(cost.entryCount)} {cost.entryCount === 1 ? 'entry' : 'entries'} · {count(cost.pictureCount)}{' '}
          {cost.pictureCount === 1 ? 'image' : 'images'} · about {size(cost.totalBytes)}
        </strong>
        <span className="hint"> of {size(cost.roomBytes)} free</span>
      </p>
      <div className="import-cost-bar" aria-hidden="true">
        <div className="import-cost-fill" style={{ width: `${String(Math.round(share * 100))}%` }} />
      </div>
      <p className="import-cost-verdict" role="status">
        {cost.fits
          ? `Fits. This ${T.journal} will be about ${String(Math.round(cost.fillAfter * 100))}% full afterwards.`
          : `About ${size(cost.totalBytes - cost.roomBytes)} too much. Leave some out to continue.`}
      </p>
      {cost.withPlaceholders > 0 && (
        <p className="hint">
          {count(cost.withPlaceholders)} selected {cost.withPlaceholders === 1 ? 'entry shows' : 'entries show'}{' '}
          an image that is not coming, and will have a placeholder where it was.
        </p>
      )}
      {cost.fits && cost.losesRotation && (
        <p className="warn">
          After this, this {T.journal} will be too full to replace its master key, which you would need if
          its password leaked. Make the {T.container} bigger to get that back. Everything else keeps working.
        </p>
      )}
    </div>
  );
}

const KEPT_COUNTED: Readonly<Record<string, readonly [string, string]>> = {
  html: ['HTML block', 'HTML blocks'],
  math: ['maths block', 'maths blocks'],
  footnote: ['footnote', 'footnotes'],
  reference: ['reference link', 'reference links'],
  plugin: ['plugin block', 'plugin blocks'],
  comment: ['comment', 'comments'],
  image: [`picture ${T.App} cannot show`, `pictures ${T.App} cannot show`],
  link: ['link', 'links'],
  table: ['table', 'tables'],
  list: ['list', 'lists'],
  other: ['other part', 'other parts'],
};

const counted = (n: number, [one, many]: readonly [string, string]): string => `${count(n)} ${n === 1 ? one : many}`;

export function FormattingReport({
  entries,
  leftOut,
  joplin,
  source,
}: {
  entries: readonly ReviewEntry[];
  source?: ImportPreviewResponse['source'];
  leftOut?: ImportPreviewResponse['leftOut'];
  joplin?: ImportPreviewResponse['joplinLeftOut'];
}) {
  const reasons = new Map<string, number>();
  let withKept = 0;
  const files = { video: 0, audio: 0, pdf: 0 };
  for (const entry of entries) {
    const kept = Object.entries(entry.kept ?? {}).filter(([, n]) => n > 0);
    if (kept.length > 0) withKept += 1;
    for (const [reason, n] of kept) reasons.set(reason, (reasons.get(reason) ?? 0) + n);
    for (const kind of ['video', 'audio', 'pdf'] as const) files[kind] += entry.unsupported?.[kind] ?? 0;
  }
  const unheld = [
    ...(files.video > 0 ? [counted(files.video, ['video', 'videos'])] : []),
    ...(files.audio > 0 ? [counted(files.audio, ['audio recording', 'audio recordings'])] : []),
    ...(files.pdf > 0 ? [counted(files.pdf, ['PDF', 'PDFs'])] : []),
  ];
  const behind = [
    ...(leftOut !== undefined && leftOut.canvas > 0 ? [counted(leftOut.canvas, ['Canvas file', 'Canvas files'])] : []),
    ...(leftOut !== undefined && leftOut.settings > 0 ? [counted(leftOut.settings, ['Obsidian settings file', 'Obsidian settings files'])] : []),
    ...(leftOut !== undefined && leftOut.other > 0 ? [counted(leftOut.other, ['other file', 'other files'])] : []),
    ...(leftOut !== undefined && leftOut.bookmarks > 0
      ? [counted(leftOut.bookmarks, ['bookmark that names nothing brought in', 'bookmarks that name nothing brought in'])]
      : []),
  ];
  const embeds = leftOut?.embeds ?? 0;
  const inJoplin = [
    ...(joplin !== undefined && joplin.unused > 0 ? [counted(joplin.unused, ['file no note shows', 'files no note shows'])] : []),
    ...(joplin !== undefined && joplin.files > 0
      ? [counted(joplin.files, ['linked file of another kind, whose link stays as written', 'linked files of other kinds, whose links stay as written'])]
      : []),
    ...(joplin !== undefined && joplin.revisions > 0 ? [counted(joplin.revisions, ['earlier version of a note', 'earlier versions of notes'])] : []),
    ...(joplin !== undefined && (joplin.emptyTags ?? 0) > 0 ? [counted(joplin.emptyTags ?? 0, ['tag on no note', 'tags on no note'])] : []),
    ...(joplin !== undefined && (joplin.pages ?? 0) > 0
      ? [
          counted(joplin.pages ?? 0, [
            'saved web page’s menus, styles and page layout (its article, pictures and links come in)',
            'saved web pages’ menus, styles and page layout (their articles, pictures and links come in)',
          ]),
        ]
      : []),
  ];
  const locked = joplin?.encrypted ?? 0;
  if (withKept === 0 && unheld.length === 0 && behind.length === 0 && embeds === 0 && inJoplin.length === 0 && locked === 0) return null;
  const parts = [...reasons].map(([reason, n]) => counted(n, KEPT_COUNTED[reason] ?? KEPT_COUNTED.other!));
  return (
    <div className="import-formatting" role="note" aria-label="Formatting report">
      <p>
        {count(entries.length - withKept)} {entries.length - withKept === 1 ? 'entry' : 'entries'} converted fully
        {withKept > 0 && (
          <>
            {' · '}
            {count(withKept)} with parts kept exactly as written ({parts.join(', ')})
          </>
        )}
        .
      </p>
      {withKept > 0 && (
        <p className="hint">Kept parts are shown in the entry as a labelled block, and come back out unchanged in an export.</p>
      )}
      {unheld.length > 0 && (
        <p className="hint">
          Not brought in: {unheld.join(', ')}. {T.App} cannot hold these yet; each stays in its entry as the line that
          named it.
        </p>
      )}
      {embeds > 0 && (
        <p className="hint">
          {counted(embeds, ['note embedded mid-sentence', 'notes embedded mid-sentence'])}{' '}
          {embeds === 1 ? 'becomes a link' : 'become links'}.
        </p>
      )}
      {behind.length > 0 && (
        <p className="hint">
          {source === 'markdown' ? 'Left in the folder' : 'Left in the Obsidian vault'}: {behind.join(', ')}.
        </p>
      )}
      {locked > 0 && (
        <p className="hint">
          <strong>
            {counted(locked, ['item Joplin still holds encrypted', 'items Joplin still holds encrypted'])}{' '}
            {locked === 1 ? 'was' : 'were'} skipped.
          </strong>{' '}
          Let Joplin finish decrypting, then import again.
        </p>
      )}
      {inJoplin.length > 0 && <p className="hint">Left in Joplin: {inJoplin.join(', ')}.</p>}
    </div>
  );
}
