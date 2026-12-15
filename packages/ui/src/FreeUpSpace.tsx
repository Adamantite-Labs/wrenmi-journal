import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import type {
  EmptyTrashResponse,
  StoredAttachment,
  StoredAttachmentsResponse,
  RepackAttachmentsResponse,
  TrashUsage,
  VersionUsage,
  VaultUsageResponse,
} from '@wrenmi/api-contract';

import { useUsage } from './Usage.js';

import { presetsMet } from './attachment-offers.js';
import { PRESET_LABELS, presetKeeps } from './AttachmentImage.js';
import { fileKindOf } from './file-kinds.js';
import { count, mb, size } from './format.js';
import { canReduceAudio, reduceAudio } from './optimise-audio.js';
import { optimiseStored, type Preset } from './optimise-stored.js';
import { QUALITY_PRESETS } from '@wrenmi/api-contract';
import { T } from './terms.js';
import { call, type Transport } from './transport.js';

export interface FreeUpChoices {
  readonly images: 'leave' | Preset;
  readonly audio: 'leave' | 'music';
  readonly history: boolean;
  readonly trash: boolean;
  readonly compact: boolean;
}

export const DEFAULT_CHOICES: FreeUpChoices = {
  images: 'balanced',
  audio: 'leave',
  history: false,
  trash: false,
  compact: true,
};

export interface FreeUpPlan {
  readonly images: readonly StoredAttachment[];
  readonly withDetails: number;
  readonly alreadySmall: number;
  readonly audio: readonly StoredAttachment[];
}

export function planFreeUp(attachments: readonly StoredAttachment[], choices: FreeUpChoices): FreeUpPlan {
  const images: StoredAttachment[] = [];
  let withDetails = 0;
  let alreadySmall = 0;
  const audio: StoredAttachment[] = [];
  for (const a of attachments) {
    const kind = fileKindOf(a.mediaType, a.name).kind;
    if (kind === 'image' && choices.images !== 'leave') {
      if (presetsMet(a.storedAs).includes(choices.images)) alreadySmall += 1;
      else {
        images.push(a);
        if (a.metadata === 'present' || a.metadata === 'unknown') withDetails += 1;
      }
    } else if (kind === 'audio' && choices.audio === 'music' && canReduceAudio(a.mediaType)) {
      audio.push(a);
    }
  }
  return { images, withDetails, alreadySmall, audio };
}

export interface Rough {
  readonly low: number;
  readonly high: number;
}

function presetRange(preset: Preset): readonly [number, number] {
  const [low, high] = QUALITY_PRESETS[preset].typicalSaving.replace('%', '').split('–').map((n) => Number(n) / 100);
  return [low ?? 0, high ?? low ?? 0];
}

const RE_ENCODED: readonly [number, number] = [0.1, 0.4];

const AUDIO_RANGE: Readonly<Record<string, readonly [number, number]>> = {
  'audio/wav': [0.85, 0.95],
  'audio/flac': [0.7, 0.9],
  'audio/mpeg': [0, 0.6],
  'audio/mp4': [0, 0.5],
};

export function estimateFreeUp(
  plan: FreeUpPlan,
  choices: FreeUpChoices,
  history: number,
  trash: number,
  compact = 0,
): {
  readonly images: Rough;
  readonly audio: Rough;
  readonly history: number;
  readonly trash: number;
  readonly compact: number;
  readonly total: Rough;
} {
  const add = (files: readonly StoredAttachment[], rangeOf: (a: StoredAttachment) => readonly [number, number]): Rough =>
    files.reduce(
      (acc, a) => {
        const [low, high] = rangeOf(a);
        return { low: acc.low + a.byteLength * low, high: acc.high + a.byteLength * high };
      },
      { low: 0, high: 0 },
    );
  const images =
    choices.images === 'leave'
      ? { low: 0, high: 0 }
      : add(plan.images, (a) =>
          a.storedAs === 'as-supplied' || a.storedAs === 'unknown' ? presetRange(choices.images as Preset) : RE_ENCODED,
        );
  const audio = add(plan.audio, (a) => AUDIO_RANGE[a.mediaType] ?? [0, 0.5]);
  const fixed = (choices.history ? history : 0) + (choices.trash ? trash : 0) + (choices.compact ? compact : 0);
  return {
    images: { low: Math.round(images.low), high: Math.round(images.high) },
    audio: { low: Math.round(audio.low), high: Math.round(audio.high) },
    history: choices.history ? history : 0,
    trash: choices.trash ? trash : 0,
    compact: choices.compact ? compact : 0,
    total: { low: Math.round(images.low + audio.low + fixed), high: Math.round(images.high + audio.high + fixed) },
  };
}

export function compactSaving(
  attachments: readonly StoredAttachment[],
  plan: FreeUpPlan,
): { readonly files: number; readonly bytes: number } {
  const reencoded = new Set([...plan.images, ...plan.audio].map((a) => a.blobId));
  let files = 0;
  let bytes = 0;
  for (const a of attachments) {
    const saves = a.repackSavesBytes ?? 0;
    if (saves > 0 && !reencoded.has(a.blobId)) {
      files += 1;
      bytes += saves;
    }
  }
  return { files, bytes };
}

export type FreeUpStep = 'images' | 'audio' | 'other';

export function freeUpSteps(
  attachments: readonly StoredAttachment[],
  historyCount: number,
  trashCount: number,
): readonly FreeUpStep[] {
  const steps: FreeUpStep[] = [];
  if (planFreeUp(attachments, { ...DEFAULT_CHOICES, images: 'maximum' }).images.length > 0) steps.push('images');
  if (planFreeUp(attachments, { ...DEFAULT_CHOICES, images: 'leave', audio: 'music' }).audio.length > 0) steps.push('audio');
  if (attachments.some((a) => (a.repackSavesBytes ?? 0) > 0) || historyCount > 0 || trashCount > 0) steps.push('other');
  return steps;
}

export function startingChoices(attachments: readonly StoredAttachment[]): FreeUpChoices {
  const balanced = planFreeUp(attachments, DEFAULT_CHOICES).images.length > 0;
  return balanced ? DEFAULT_CHOICES : { ...DEFAULT_CHOICES, images: 'leave' };
}

export function roughly(range: Rough): string {
  const low = range.low / (1024 * 1024);
  const high = range.high / (1024 * 1024);
  const one = (n: number): string => (n >= 10 ? String(Math.round(n)) : n.toFixed(1));
  if (high < 0.1) return 'under 0.1 MB';
  if (one(low) === one(high)) return `about ${one(high)} MB`;
  return `about ${one(low)}–${one(high)} MB`;
}

interface Outcome {
  smaller: number;
  savedBytes: number;
  notSmaller: number;
  unreadable: number;
  failed: number;
  historyBytes: number;
  trashEntries: number;
  compacted: number;
  compactBytes: number;
  stopped: boolean;
}

const REPACK_BATCH = 20;

const TRASH_BATCH = 200;

const STEP_NAMES: Readonly<Record<FreeUpStep | 'review', string>> = {
  images: 'Images',
  audio: 'Audio',
  other: 'Everything else',
  review: 'Review',
};

export function FreeUpSpace({
  transport,
  onClose,
  onDone,
  onMakeBigger,
}: {
  readonly transport: Transport;
  readonly onClose: () => void;
  readonly onDone: () => void;
  readonly onMakeBigger?: (() => void) | undefined;
}) {
  const [listing, setListing] = useState<readonly StoredAttachment[] | null>(null);
  const [history, setHistory] = useState<VersionUsage | null>(null);
  const [trash, setTrash] = useState<TrashUsage | null>(null);
  const [choices, setChoices] = useState<FreeUpChoices>(DEFAULT_CHOICES);
  const [at, setAt] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const [working, setWorking] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reread, setReread] = useState(0);
  const usage = useUsage(transport, reread);
  const [before, setBefore] = useState<VaultUsageResponse | null>(null);
  const stop = useRef(false);

  useEffect(() => {
    let live = true;
    void Promise.all([
      call<StoredAttachmentsResponse>(transport, 'GET', '/attachments'),
      call<VersionUsage>(transport, 'GET', '/entries/versions'),
      call<TrashUsage>(transport, 'GET', '/entries/trash/usage'),
    ])
      .then(([listed, versions, trashed]) => {
        if (!live) return;
        setListing(listed.attachments);
        setHistory(versions);
        setTrash(trashed);
        setChoices(startingChoices(listed.attachments));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport]);

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && working === null) onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [working, onClose]);

  const historyCount = history?.count ?? 0;
  const trashCount = trash?.count ?? 0;
  const kinds = listing === null ? [] : freeUpSteps(listing, historyCount, trashCount);
  const steps: readonly (FreeUpStep | 'review')[] = kinds.length === 0 ? [] : [...kinds, 'review'];
  const step = steps[Math.min(at, steps.length - 1)];
  const plan = listing === null ? null : planFreeUp(listing, choices);
  const compactable = listing === null || plan === null ? { files: 0, bytes: 0 } : compactSaving(listing, plan);
  const estimate =
    plan === null ? null : estimateFreeUp(plan, choices, history?.byteLength ?? 0, trash?.byteLength ?? 0, compactable.bytes);
  const set = (patch: Partial<FreeUpChoices>): void => setChoices((was) => ({ ...was, ...patch }));
  const goTo = (index: number): void => {
    setAt(index);
    setFurthest((was) => Math.max(was, index));
  };
  const presetSaving = (preset: Preset): { readonly files: number; readonly range: Rough } => {
    if (listing === null) return { files: 0, range: { low: 0, high: 0 } };
    const byPreset = { ...choices, images: preset };
    const its = planFreeUp(listing, byPreset);
    return { files: its.images.length, range: estimateFreeUp(its, byPreset, 0, 0).images };
  };
  const doCompact = choices.compact && compactable.files > 0;
  const doHistory = choices.history && historyCount > 0;
  const doTrash = choices.trash && trashCount > 0;
  const anything =
    plan !== null && (doCompact || plan.images.length > 0 || plan.audio.length > 0 || doHistory || doTrash);

  const run = async (): Promise<void> => {
    if (plan === null) return;
    stop.current = false;
    setBefore(usage);
    const files = [
      ...plan.images.map((a) => () => optimiseStored(transport, a.blobId, choices.images as Preset)),
      ...plan.audio.map((a) => () => reduceAudio(transport, a.blobId, 'music')),
    ];
    const result: Outcome = {
      smaller: 0,
      savedBytes: 0,
      notSmaller: plan.alreadySmall,
      unreadable: 0,
      failed: 0,
      historyBytes: 0,
      trashEntries: 0,
      compacted: 0,
      compactBytes: 0,
      stopped: false,
    };
    setWorking({ done: 0, total: files.length });
    for (const [index, one] of files.entries()) {
      if (stop.current) {
        result.stopped = true;
        break;
      }
      const done = await one();
      if (done.outcome === 'optimised') {
        result.smaller += 1;
        result.savedBytes += done.beforeBytes - done.afterBytes;
      } else if (done.outcome === 'failed') result.failed += 1;
      else if (done.why === 'unreadable-format' || done.why === 'too-long') result.unreadable += 1;
      else result.notSmaller += 1;
      setWorking({ done: index + 1, total: files.length });
    }
    try {
      if (!result.stopped && doHistory) {
        await call(transport, 'DELETE', '/entries/versions');
        result.historyBytes = history?.byteLength ?? 0;
      }
      if (!result.stopped && doCompact) {
        for (let more = true; more && !stop.current; ) {
          const got = await call<RepackAttachmentsResponse>(transport, 'POST', '/attachments/repack', { limit: REPACK_BATCH });
          result.compacted += got.repacked;
          result.failed += got.failed;
          more = got.remaining > 0 && got.repacked > 0;
        }
        result.compactBytes = compactable.bytes;
      }
      if (!result.stopped && doTrash) {
        for (let more = true; more && !stop.current; ) {
          const got = await call<EmptyTrashResponse>(transport, 'POST', '/trash/empty', { limit: TRASH_BATCH });
          result.trashEntries += got.entries;
          more = !got.done;
        }
      }
    } catch {
      result.failed += 1;
    }
    setWorking(null);
    setOutcome(result);
    setReread((n) => n + 1);
    onDone();
  };

  const loaded = plan !== null && history !== null && trash !== null;

  return (
    <div className="scrim">
      <div className="ingest-prompt card free-up" role="dialog" aria-modal="true" aria-label="Free up space">
        <header className="free-up-head">
          <span className="free-up-badge" aria-hidden="true">
            <Line size={26}>{MARKS.database}</Line>
          </span>
          <span>
            <h2>Free up space in this {T.journal}</h2>
            <p className="hint">Make large files smaller, and clear what this {T.journal} no longer needs.</p>
          </span>
          {working === null && (
            <button type="button" className="free-up-close" aria-label="Close" title="Close (Esc)" onClick={onClose}>
              <Line size={18}>{MARKS.x}</Line>
            </button>
          )}
        </header>
        {outcome !== null ? (
          <>
            {before !== null && usage !== null && (
              <div className="free-up-estimate done">
                <span className="free-up-drive" aria-hidden="true">
                  <Line size={26}>{MARKS.drive}</Line>
                </span>
                <Measured was={before} now={usage} />
              </div>
            )}
            <p role="status">{said(outcome)}</p>
            <div className="row">
              <button type="button" autoFocus onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : working !== null ? (
          <>
            <p role="status">
              Making files smaller: {count(working.done)} of {count(working.total)}…
            </p>
            <progress value={working.done} max={Math.max(1, working.total)} />
            <p className="hint">Stopping keeps what is already done and leaves the rest as it is.</p>
            <div className="row">
              <button type="button" className="secondary" onClick={() => (stop.current = true)}>
                Stop
              </button>
            </div>
          </>
        ) : !loaded ? (
          <p className="hint">Reading what this {T.journal} holds…</p>
        ) : step === undefined ? (
          <>
            <p className="free-up-nothing" role="status">
              Nothing here can be freed. Every file is as small as it gets, and there is no history or trash to clear.
            </p>
            <div className="row free-up-actions">
              <button type="button" className="secondary" onClick={onClose}>
                Close
              </button>
              {onMakeBigger !== undefined && (
                <button type="button" onClick={onMakeBigger}>
                  Make the {T.container} bigger…
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {estimate !== null && usage !== null && (
              <div className="free-up-estimate" role="status" aria-live="polite">
                <span className="free-up-drive" aria-hidden="true">
                  <Line size={26}>{MARKS.drive}</Line>
                </span>
                <Fullness now={usage} freed={estimate.total.high === 0 ? null : estimate.total} />
                <Total range={estimate.total} />
              </div>
            )}
            <ol className="free-up-steps" aria-label="Steps">
              {steps.map((name, index) => (
                <li key={name} className={index === at ? 'current' : index < at ? 'past' : undefined}>
                  <button
                    type="button"
                    className="free-up-step"
                    aria-current={index === at ? 'step' : undefined}
                    disabled={index > furthest}
                    onClick={() => goTo(index)}
                  >
                    <span className="free-up-step-number" aria-hidden="true">
                      {index + 1}
                    </span>
                    {STEP_NAMES[name]}
                  </button>
                </li>
              ))}
            </ol>

            {step === 'images' && (
              <fieldset className="free-up-kind">
                <legend>
                  <Line size={22}>{MARKS.image}</Line>
                  Images
                  {estimate !== null && estimate.images.high > 0 && <span className="free-up-share">{roughly(estimate.images)}</span>}
                </legend>
                <div className="free-up-tiles">
                  <label className="choice">
                    <input type="radio" name="free-images" checked={choices.images === 'leave'} onChange={() => set({ images: 'leave' })} />
                    <span className="choice-label">Leave as they are</span>
                  </label>
                  {(['high', 'balanced', 'maximum'] as const).map((preset) => {
                    const saving = presetSaving(preset);
                    return (
                      <label className="choice" key={preset}>
                        <input
                          type="radio"
                          name="free-images"
                          checked={choices.images === preset}
                          disabled={saving.files === 0}
                          onChange={() => set({ images: preset })}
                        />
                        <span>
                          <span className="choice-label">{PRESET_LABELS[preset]}</span>
                          <span className="hint">{presetKeeps(preset)}</span>
                          <span className="hint free-up-tile-saving">
                            {saving.files === 0 ? 'already this small' : `frees ${roughly(saving.range)}`}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="hint">
                  {choices.images === 'leave'
                    ? 'No picture is changed.'
                    : `${count(plan.images.length)} ${plan.images.length === 1 ? 'picture' : 'pictures'} (${mb(sum(plan.images))}) to make smaller.` +
                      (plan.alreadySmall > 0 ? ` ${count(plan.alreadySmall)} already this small.` : '')}
                </p>
                {choices.images !== 'leave' && plan.withDetails > 0 && (
                  <p className="hint free-up-cost">
                    Making a picture smaller also removes its details, such as where and when it was taken.{' '}
                    {count(plan.withDetails)} of these {plan.withDetails === 1 ? 'pictures still has' : 'pictures may still have'} them.
                  </p>
                )}
              </fieldset>
            )}

            {step === 'audio' && (
              <fieldset className="free-up-kind">
                <legend>
                  <Line size={22}>{MARKS.music}</Line>
                  Audio
                  {estimate !== null && estimate.audio.high > 0 && <span className="free-up-share">{roughly(estimate.audio)}</span>}
                </legend>
                <div className="free-up-tiles two">
                  <label className="choice">
                    <input type="radio" name="free-audio" checked={choices.audio === 'leave'} onChange={() => set({ audio: 'leave' })} />
                    <span className="choice-label">Leave as it is</span>
                  </label>
                  <label className="choice">
                    <input type="radio" name="free-audio" checked={choices.audio === 'music'} onChange={() => set({ audio: 'music' })} />
                    <span>
                      <span className="choice-label">Music quality</span>
                      <span className="hint">stereo, 128 kbps</span>
                    </span>
                  </label>
                </div>
                <p className="hint">
                  {choices.audio === 'leave'
                    ? 'No recording is changed. Speech quality is chosen one recording at a time, from its menu.'
                    : `${count(plan.audio.length)} ${plan.audio.length === 1 ? 'recording' : 'recordings'} (${mb(sum(plan.audio))}) to make smaller, without their tags.`}
                </p>
              </fieldset>
            )}

            {step === 'other' && (
              <fieldset className="free-up-kind">
                <legend>
                  <Line size={22}>{MARKS.layers}</Line>
                  Everything else
                  <span className="free-up-share">Choose any</span>
                </legend>
                <div className="free-up-tiles three">
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={doCompact}
                      disabled={compactable.files === 0}
                      onChange={(e) => set({ compact: e.currentTarget.checked })}
                    />
                    <span>
                      <span className="choice-label">Store files more compactly</span>
                      <span className="hint">
                        {compactable.files === 0 ? 'already done' : `frees about ${size(compactable.bytes)}, and no file is changed`}
                      </span>
                    </span>
                  </label>
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={doHistory}
                      disabled={historyCount === 0}
                      onChange={(e) => set({ history: e.currentTarget.checked })}
                    />
                    <span>
                      <span className="choice-label">Clear all history</span>
                      <span className="hint">
                        {historyCount === 0 ? 'no earlier versions kept' : `frees ${size(history?.byteLength ?? 0)}`}
                      </span>
                    </span>
                  </label>
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={doTrash}
                      disabled={trashCount === 0}
                      onChange={(e) => set({ trash: e.currentTarget.checked })}
                    />
                    <span>
                      <span className="choice-label">Empty the trash</span>
                      <span className="hint">
                        {trashCount === 0
                          ? 'already empty'
                          : `${count(trashCount)} ${trashCount === 1 ? 'entry' : 'entries'}, frees at least ${size(trash?.byteLength ?? 0)}`}
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>
            )}

            {step === 'review' && (
              <section className="free-up-kind free-up-review" aria-label="What will change">
                <ul className="free-up-plan">
                  {[
                    {
                      kind: 'images' as const,
                      doing: plan.images.length > 0,
                      said: `${count(plan.images.length)} ${plan.images.length === 1 ? 'picture' : 'pictures'} made smaller · ${choices.images === 'leave' ? '' : PRESET_LABELS[choices.images]}`,
                      worth: estimate === null ? '' : roughly(estimate.images),
                      cost:
                        plan.withDetails > 0
                          ? `${count(plan.withDetails)} ${plan.withDetails === 1 ? 'loses' : 'lose'} where and when ${plan.withDetails === 1 ? 'it was' : 'they were'} taken`
                          : null,
                    },
                    {
                      kind: 'audio' as const,
                      doing: plan.audio.length > 0,
                      said: `${count(plan.audio.length)} ${plan.audio.length === 1 ? 'recording' : 'recordings'} at music quality`,
                      worth: estimate === null ? '' : roughly(estimate.audio),
                      cost: null,
                    },
                    {
                      kind: 'other' as const,
                      doing: doCompact,
                      said: `${count(compactable.files)} ${compactable.files === 1 ? 'file' : 'files'} stored more compactly, unchanged`,
                      worth: `about ${size(compactable.bytes)}`,
                      cost: null,
                    },
                    {
                      kind: 'other' as const,
                      doing: doHistory,
                      said: `All history cleared, ${count(historyCount)} earlier ${historyCount === 1 ? 'version' : 'versions'}`,
                      worth: size(history?.byteLength ?? 0),
                      cost: null,
                    },
                    {
                      kind: 'other' as const,
                      doing: doTrash,
                      said: `${count(trashCount)} ${trashCount === 1 ? 'entry' : 'entries'} in the trash deleted forever`,
                      worth: `at least ${size(trash?.byteLength ?? 0)}`,
                      cost: null,
                    },
                  ]
                    .filter((line) => line.doing)
                    .map((line) => (
                      <li key={line.said}>
                        <span>
                          <span className="free-up-plan-said">{line.said}</span>
                          {line.cost !== null && <span className="hint">{line.cost}</span>}
                        </span>
                        <span className="free-up-share">{line.worth}</span>
                        <button
                          type="button"
                          className="link"
                          aria-label={`Change ${STEP_NAMES[line.kind]}`}
                          onClick={() => goTo(steps.indexOf(line.kind))}
                        >
                          Change
                        </button>
                      </li>
                    ))}
                </ul>
                {!anything && <p className="hint">Nothing chosen. Go back to choose what to free.</p>}
                <p className="hint note-line free-up-note">
                  <span className="note-mark" aria-hidden="true">
                    i
                  </span>
                  <span>
                    A rough guide from typical files. Each file is measured as it is done, and nothing is changed that
                    would not get smaller, so the real figure can be lower. Files such as PDFs are left as they are.{' '}
                    <strong>This cannot be undone.</strong>
                  </span>
                </p>
              </section>
            )}

            <div className="row free-up-actions">
              <button type="button" className="secondary" onClick={onClose}>
                Cancel
              </button>
              <span className="free-up-count">
                Step {at + 1} of {steps.length}
              </span>
              <button type="button" className="secondary" disabled={at === 0} onClick={() => goTo(at - 1)}>
                Back
              </button>
              {step === 'review' ? (
                <button type="button" className="danger free-up-go" disabled={!anything} onClick={() => void run()}>
                  <Line size={18}>{MARKS.sparkles}</Line>
                  {!anything ? 'Nothing chosen' : estimate === null || estimate.total.high === 0 ? 'Free up space' : `Free ${roughly(estimate.total)}`}
                </button>
              ) : (
                <button type="button" className="emphasis" onClick={() => goTo(at + 1)}>
                  Next
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const MARKS: Readonly<Record<'database' | 'drive' | 'leaf' | 'image' | 'music' | 'layers' | 'sparkles' | 'x', ReactNode>> = {
  database: (
    <>
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M3 5V19A9 3 0 0 0 21 19V5" />
      <path d="M3 12A9 3 0 0 0 21 12" />
    </>
  ),
  drive: (
    <>
      <path d="M10 16h.01" />
      <path d="M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
      <path d="M21.946 12.013H2.054" />
      <path d="M6 16h.01" />
    </>
  ),
  leaf: (
    <>
      <path d="M11 20a10 10 0 0010-10 25.9 25.9 0 00-1.04-7.281 1 1 0 00-1.755-.325C15.833 5.5 13 5.5 9.8 6.1A7 7 0 0011 20" />
      <path d="M2 21a5 5 0 012.911-4.544C7.613 15.212 8.351 15.24 11 13" />
    </>
  ),
  image: (
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </>
  ),
  music: (
    <>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </>
  ),
  layers: (
    <>
      <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
      <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
      <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
      <path d="M20 2v4" />
      <path d="M22 4h-4" />
      <circle cx="4" cy="20" r="2" />
    </>
  ),
  x: (
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>
  ),
};

function Line({ size: side, children }: { readonly size: number; readonly children: ReactNode }) {
  return (
    <svg
      className="line-mark"
      viewBox="0 0 24 24"
      width={side}
      height={side}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

function Total({ range }: { readonly range: Rough }) {
  if (range.high === 0) return <p className="free-up-total none">Nothing chosen to free yet</p>;
  const said = roughly(range);
  const [lead, figure] = said.startsWith('about ') ? ['Frees about', said.slice('about '.length)] : ['Frees', said];
  return (
    <p className="free-up-total">
      <Line size={20}>{MARKS.leaf}</Line>
      <span className="free-up-lead">{lead}</span> <strong>{figure}</strong>
    </p>
  );
}

const sum = (files: readonly StoredAttachment[]): number => files.reduce((n, a) => n + a.byteLength, 0);

function said(o: Outcome): string {
  const parts: string[] = [];
  const freed = o.savedBytes + o.historyBytes + o.compactBytes;
  if (o.compacted > 0) parts.push(`${count(o.compacted)} ${o.compacted === 1 ? 'file' : 'files'} stored more compactly, unchanged.`);
  if (o.smaller > 0) parts.push(`${count(o.smaller)} ${o.smaller === 1 ? 'file' : 'files'} made smaller, saving ${mb(o.savedBytes)}.`);
  if (o.historyBytes > 0) parts.push(`History cleared, ${mb(o.historyBytes)}.`);
  if (o.trashEntries > 0) parts.push(`${count(o.trashEntries)} ${o.trashEntries === 1 ? 'entry' : 'entries'} deleted from the trash.`);
  if (o.notSmaller > 0) parts.push(`${count(o.notSmaller)} already as small as they get.`);
  if (o.unreadable > 0) parts.push(`${count(o.unreadable)} could not be read, or were too long, and were left alone.`);
  if (o.failed > 0) parts.push(`${count(o.failed)} could not be changed.`);
  if (o.stopped) parts.push('Stopped: the rest is as it was.');
  if (parts.length === 0) return 'Nothing was changed.';
  return (freed > 0 ? `Freed about ${mb(freed)}. ` : '') + parts.join(' ');
}

const WARNING_LINE = 0.7;

export function fullnessAfter(
  now: Pick<VaultUsageResponse, 'usedBytes' | 'regionBytes' | 'headroomBytes' | 'headroomTextEntries'>,
  freed: Rough,
): { readonly low: number; readonly high: number; readonly roomLow: number; readonly roomHigh: number } {
  const region = Math.max(1, now.regionBytes);
  const perEntry = now.headroomTextEntries > 0 ? now.headroomBytes / now.headroomTextEntries : 0;
  const room = (bytes: number): number => (perEntry > 0 ? Math.round((now.headroomBytes + bytes) / perEntry) : 0);
  return {
    low: Math.max(0, now.usedBytes - freed.high) / region,
    high: Math.max(0, now.usedBytes - freed.low) / region,
    roomLow: room(freed.low),
    roomHigh: room(freed.high),
  };
}

const pct = (fraction: number): number => Math.round(fraction * 100);

function Bar({ solid, shaded, label }: { readonly solid: number; readonly shaded?: number; readonly label: string }) {
  const over = (shaded ?? solid) >= WARNING_LINE;
  return (
    <span className={over ? 'fullness-bar over' : 'fullness-bar'} role="img" aria-label={label}>
      <span className="fullness-fill" style={{ width: `${String(Math.min(100, solid * 100))}%` }} />
      {shaded !== undefined && shaded > solid && (
        <span
          className="fullness-range"
          style={{ left: `${String(solid * 100)}%`, width: `${String(Math.min(100, shaded * 100) - solid * 100)}%` }}
        />
      )}
      <span className="fullness-line" style={{ left: `${String(WARNING_LINE * 100)}%` }} aria-hidden="true" />
    </span>
  );
}

export function Fullness({ now, freed }: { readonly now: VaultUsageResponse; readonly freed: Rough | null }) {
  const nowFraction = now.usedBytes / Math.max(1, now.regionBytes);
  const after = freed === null ? null : fullnessAfter(now, freed);
  const range = (a: number, b: number): string => (a === b ? `${count(a)}` : `${count(a)}–${count(b)}`);
  return (
    <div className="fullness">
      <div className="fullness-row">
        <span className="fullness-name">Now</span>
        <Bar solid={nowFraction} label={`Now ${String(pct(nowFraction))} per cent full`} />
        <span className="fullness-said">
          {pct(nowFraction)}% full · room for about {count(now.headroomTextEntries)} more entries
        </span>
      </div>
      {after !== null && (
        <div className="fullness-row">
          <span className="fullness-name">After</span>
          <Bar
            solid={after.low}
            shaded={after.high}
            label={`After, about ${String(pct(after.low))} to ${String(pct(after.high))} per cent full`}
          />
          <span className="fullness-said">
            about {pct(after.low) === pct(after.high) ? pct(after.high) : `${String(pct(after.low))}–${String(pct(after.high))}`}% full · room for
            about {range(after.roomLow, after.roomHigh)} more entries
          </span>
        </div>
      )}
      {after !== null && nowFraction >= WARNING_LINE && after.high < WARNING_LINE && (
        <p className="fullness-under">Below the warning line, at {pct(WARNING_LINE)}%.</p>
      )}
    </div>
  );
}

function Measured({ was, now }: { readonly was: VaultUsageResponse; readonly now: VaultUsageResponse }) {
  const wasFraction = was.usedBytes / Math.max(1, was.regionBytes);
  const nowFraction = now.usedBytes / Math.max(1, now.regionBytes);
  return (
    <div className="fullness">
      <div className="fullness-row">
        <span className="fullness-name">Was</span>
        <Bar solid={wasFraction} label={`Was ${String(pct(wasFraction))} per cent full`} />
        <span className="fullness-said">{pct(wasFraction)}% full</span>
      </div>
      <div className="fullness-row">
        <span className="fullness-name">Now</span>
        <Bar solid={nowFraction} label={`Now ${String(pct(nowFraction))} per cent full`} />
        <span className="fullness-said">
          {pct(nowFraction)}% full · room for about {count(now.headroomTextEntries)} more entries
        </span>
      </div>
    </div>
  );
}
