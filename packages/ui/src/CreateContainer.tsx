import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import type {
  CreateContainerResponse,
  CreationOptionsResponse,
  CreationProgressResponse,
  PresentKeyResponse,
  RecoveryWordsResponse,
  CustomSizeInfo,
  NameAdviceResponse,
  SizePresetInfo,
} from '@wrenmi/api-contract';

import {
  ApiCallError,
  call,
  canChooseNewContainer,
  chooseNewContainer,
  type Transport,
} from './transport.js';
import { count, mb } from './format.js';
import { PasswordStrength } from './PasswordStrength.js';
import { LongTermAccess } from './LongTermAccess.js';
import { FolderMark, InfoMark, SaveLocation, useDestinationCheck } from './SaveLocation.js';
import { KeptCopiesNote } from './KeptCopies.js';
import { AppFoot } from './shell.js';
import { T } from './terms.js';
import { PasswordInput } from './PasswordInput.js';
import { KeySetup } from './KeySetup.js';
import { keyModel } from './key-models.js';
import { RecoveryWordsShown } from './RecoveryWordsShown.js';
import { Callout } from './Callout.js';
import { NO_CAUSE, causeOf } from './failure-words.js';
import { SaveDetails } from './SaveDetails.js';
import { SizeSlider } from './SizeSlider.js';
import { WrenmiMark, WrenmiWordmark } from './WrenmiMark.js';

interface Draft {
  password: string;
  confirm: string;
  keySlot: number;
  key: { readonly model: string } | null;
  keyName: string;
  words: boolean;
}

const emptyDraft = (keySlot = 0): Draft => ({ password: '', confirm: '', keySlot, key: null, keyName: '', words: false });

const freeSlot = (drafts: readonly Draft[]): number => [0, 1, 2].find((n) => !drafts.some((d) => d.keySlot === n)) ?? 0;

const CUSTOM = 'custom';

function SizeFigures({ size }: { size: Pick<SizePresetInfo, 'containerBytes' | 'perVaultBytes'> }) {
  return (
    <span className="size-figures">
      <span className="preset-disk">{mb(size.containerBytes)}</span>
      <span className="size-per">
        {mb(size.perVaultBytes)} per {T.journal}
      </span>
    </span>
  );
}

function SizeCheck() {
  return (
    <span className="size-check" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="12" height="12">
        <path
          d="M3.5 8.5l3 3 6-7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function SizeIcon({ id }: { id: string }) {
  const stroke = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  const page = 'M9 4h10l6 6v18H9z M19 4v6h6';
  const shapes: Record<string, ReactNode> = {
    'text-only': (
      <>
        <path d={page} {...stroke} />
        <path d="M13 16h8 M13 20h8 M13 24h5" {...stroke} />
      </>
    ),
    everyday: (
      <>
        <path d={page} {...stroke} />
        <circle cx="14" cy="15" r="1.6" {...stroke} />
        <path d="M11 26l5-6 3 3 2-2 3 5z" {...stroke} />
      </>
    ),
    archive: (
      <>
        <path d="M11 5h16v16 M8 8h16v16" {...stroke} />
        <rect x="5" y="11" width="16" height="16" rx="1" {...stroke} />
        <circle cx="10" cy="16" r="1.4" {...stroke} />
        <path d="M7 25l4-5 3 3 2-2 3 4z" {...stroke} />
      </>
    ),
    [CUSTOM]: (
      <g transform="translate(4 4)">
        <circle cx="12" cy="12" r="3" {...stroke} />
        <path
          d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
          {...stroke}
        />
      </g>
    ),
  };
  return (
    <svg className="size-icon" viewBox="0 0 32 32" width="44" height="44" aria-hidden="true">
      {shapes[id] ?? shapes.everyday}
    </svg>
  );
}

function CrossMark() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function SlotMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 21 7.5 12 12 3 7.5Z" />
      <path d="M3 12l9 4.5 9-4.5" />
      <path d="M3 16.5 12 21l9-4.5" />
    </svg>
  );
}

function StepPart({ n, title, hint, children }: { n: string; title: string; hint: ReactNode; children?: ReactNode }) {
  return (
    <div className="step-part">
      <span className="step-num" aria-hidden="true">
        {n}
      </span>
      <div>
        <h3>{title}</h3>
        <p className="hint">{hint}</p>
        {children !== undefined && <div className="step-part-body">{children}</div>}
      </div>
    </div>
  );
}

const STEPS = [T.JournalVault, `${T.Journals}`, 'Review'] as const;

const HEADINGS = [T.JournalVault, `${T.Journals} in this ${T.JournalVault}`, 'Review'] as const;

type Step = 0 | 1 | 2;

type Page = 0 | 1 | 2 | 3 | 4;
const LAST_PAGE: Page = 4;
const STEP_OF: readonly Step[] = [0, 0, 1, 2, 2];
const FIRST_PAGE: readonly Page[] = [0, 2, 3];

const PARTS: Partial<Record<Step, readonly { page: Page; label: string }[]>> = {
  0: [
    { page: 0, label: '1.1 Choose size' },
    { page: 1, label: '1.2 Save location' },
  ],
  2: [
    { page: 3, label: '3.1 Review configuration' },
    { page: 4, label: '3.2 Save passwords and create' },
  ],
};

function markOf(index: number, step: Step): 'on' | 'done' | 'to-do' {
  if (index === step) return 'on';
  return index > step ? 'to-do' : 'done';
}

function adviceText(advice: NameAdviceResponse): string {
  const ext = `.${advice.extension ?? ''}`;
  return advice.verdict === 'claims-a-format'
    ? `${T.AJournalVault} is not a ${ext}. A file whose name and contents disagree stands out; ` +
        'a name that claims nothing is safer.'
    : `${T.AJournalVault} needs no file extension.`;
}

function WarnMark() {
  return (
    <span className="warn-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3.5 22 20.5H2z" />
        <path d="M12 10v4.5" />
        <path d="M12 17.8v.2" />
      </svg>
    </span>
  );
}

function CreationBrand() {
  return (
    <>
      <div className="creating-brand" aria-hidden="true">
        <WrenmiMark height={130} />
        <WrenmiWordmark label={T.Name} />
        <p className="door-tagline">Secure Digital {T.Journal}</p>
      </div>
      <div className="creating-rule" aria-hidden="true">
        <span />
      </div>
    </>
  );
}

type CreatingStage = 'writing' | 'journals' | 'finishing';

function CreatingStages({ at, journals }: { at: CreatingStage; journals: number }) {
  const stages: readonly [CreatingStage, string][] = [
    ['writing', `Write the ${T.JournalVault}`],
    ['journals', journals === 1 ? `Set up your ${T.journal}` : `Set up your ${T.journals}`],
    ['finishing', 'Finish'],
  ];
  const now = stages.findIndex(([id]) => id === at);
  return (
    <ol className="creating-stages">
      {stages.map(([id, label], i) => (
        <li key={id} className={i < now ? 'done' : i === now ? 'now' : undefined} aria-current={i === now ? 'step' : undefined}>
          <span className="creating-stage-dot" aria-hidden="true">
            {i < now && <TickMark />}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function TickMark() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

export function CreateContainer({
  transport,
  onCancel,
  onCreated,
}: {
  transport: Transport;
  onCancel: () => void;
  onCreated: (result: CreateContainerResponse) => void;
}) {
  const [page, setPage] = useState<Page>(0);
  const step = STEP_OF[page]!;
  const [furthest, setFurthest] = useState<Page>(0);
  const [options, setOptions] = useState<CreationOptionsResponse | undefined>();
  const [path, setPath] = useState('');
  const [advice, setAdvice] = useState<NameAdviceResponse | undefined>();
  const [presetId, setPresetId] = useState('');
  const [customIndex, setCustomIndex] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>([emptyDraft()]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(new Set());
  const [recorded, setRecorded] = useState(false);
  const [progress, setProgress] = useState<CreationProgressResponse | null>(null);
  const [made, setMade] = useState<CreateContainerResponse | null>(null);
  const [keyOnly, setKeyOnly] = useState<readonly string[]>([]);
  useEffect(() => {
    void call(transport, 'POST', '/vault/create/draft').catch(() => undefined);
    return () => {
      void call(transport, 'POST', '/vault/create/draft/discard').catch(() => undefined);
    };
  }, [transport]);
  const [settingUp, setSettingUp] = useState<number | null>(null);
  const anyKey = drafts.some((d) => d.key !== null);
  const setDraft = (keySlot: number, change: (draft: Draft) => Draft): void =>
    setDrafts((current) => current.map((d) => (d.keySlot === keySlot ? change(d) : d)));
  const dropKey = (keySlot: number): void => {
    void call(transport, 'POST', '/vault/create/draft/key/remove', { journal: keySlot }).catch(() => undefined);
    setDraft(keySlot, (d) => ({ ...d, key: null, keyName: '' }));
  };
  const [wordsFor, setWordsFor] = useState<{ readonly slot: number; readonly words: readonly string[] } | null>(null);
  const formId = useId();
  const [turningOff, setTurningOff] = useState<{ readonly what: 'words' | 'key'; readonly slot: number } | null>(null);
  const makeWords = (keySlot: number): void => {
    void call<RecoveryWordsResponse>(transport, 'POST', '/vault/create/draft/words', { journal: keySlot })
      .then((made) => setWordsFor({ slot: keySlot, words: made.words.split(' ') }))
      .catch(() => setFailed('INTERNAL'));
  };
  const dropWords = (keySlot: number): void => {
    void call(transport, 'POST', '/vault/create/draft/words/remove', { journal: keySlot }).catch(() => undefined);
    setDraft(keySlot, (d) => ({ ...d, words: false }));
  };
  const [wordsAt, setWordsAt] = useState(0);

  const escape = useRef<() => void>(() => undefined);
  escape.current = () => {
    if (busy) return;
    if (made !== null || options === undefined || page === 0) onCancel();
    else setPage((page - 1) as Page);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null) return;
      event.preventDefault();
      escape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const shownPage = made !== null ? 'made' : busy ? 'busy' : options === undefined ? 'loading' : page;
  useEffect(() => {
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected && !active.matches(':disabled')) return;
    const heading = document.querySelector<HTMLElement>('.create h2') ?? document.querySelector<HTMLElement>('.create h1');
    if (heading === null) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [shownPage]);

  useEffect(() => {
    let live = true;
    void call<CreationOptionsResponse>(transport, 'GET', '/vault/creation-options')
      .then((loaded) => {
        if (!live) return;
        setOptions(loaded);
        setPresetId(loaded.defaultPresetId);
        const fallback = loaded.presets.find((p) => p.id === loaded.defaultPresetId)?.containerBytes ?? 0;
        const above = loaded.customSizes.findIndex((size) => size.containerBytes > fallback);
        setCustomIndex(above === -1 ? 0 : above);
      })
      .catch(() => {
        if (live) setFailed('LOAD_FAILED');
      });
    return () => {
      live = false;
    };
  }, [transport]);

  useEffect(() => {
    setRevealed(new Set());
    const hide = (): void => setRevealed(new Set());
    window.addEventListener('blur', hide);
    return () => window.removeEventListener('blur', hide);
  }, [page]);

  const adviseOn = useCallback(
    (chosen: string) => {
      setPath(chosen);
      setAdvice(undefined);
      if (chosen === '') return;
      void call<NameAdviceResponse>(transport, 'POST', '/vault/name-advice', { name: chosen })
        .then(setAdvice)
        .catch(() => undefined);
    },
    [transport],
  );

  const custom = options?.customSizes[customIndex];
  const chosen: (CustomSizeInfo & { displayName: string }) | undefined =
    presetId === CUSTOM
      ? custom === undefined
        ? undefined
        : { ...custom, displayName: 'Custom' }
      : options?.presets.find((p) => p.id === presetId);
  const wantedBytes = chosen?.containerBytes;

  const { destination, showing } = useDestinationCheck(transport, path, wantedBytes, 'container');

  const unreachable = sharedPasswordsUnreachable(drafts.map((d) => ({ password: d.password, withKey: d.key !== null })));
  const journalsReady =
    drafts.length > 0 &&
    drafts.every((d) => d.password.length > 0 && d.password === d.confirm) &&
    unreachable.length === 0;
  const complete = path !== '' && journalsReady;
  const one = drafts.length === 1;

  useEffect(() => {
    if (!busy) return;
    let live = true;
    const tick = () => {
      void call<CreationProgressResponse>(transport, 'GET', '/vault/create/progress')
        .then((next) => {
          if (live && next.running) setProgress(next);
        })
        .catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [busy, transport]);

  const create = async () => {
    setBusy(true);
    setProgress(null);
    setFailed('');
    setRevealed(new Set());
    try {
      const result = await call<CreateContainerResponse>(transport, 'POST', '/vault/create', {
        path,
        ...(presetId === CUSTOM ? { containerBytes: wantedBytes } : { presetId }),
        passwords: drafts.map((d) => d.password),
        ...(anyKey
          ? {
              withKey: drafts.map((d) => d.key !== null),
              keyFrom: drafts.map((d) => (d.key === null ? null : d.keySlot)),
              keyNames: drafts.map((d) => (d.key === null || d.keyName.trim() === '' ? null : d.keyName.trim())),
            }
          : {}),
        ...(drafts.some((d) => d.words)
          ? { recoveryWords: drafts.map((d) => d.words), wordsFrom: drafts.map((d) => (d.words ? d.keySlot : null)) }
          : {}),
      });
      setWordsAt(0);
      setKeyOnly(drafts.flatMap((d, at) => (d.key !== null && !d.words ? [`${T.Journal} ${String(at + 1)}`] : [])));
      setDrafts([emptyDraft()]);
      setMade(result);
    } catch (error) {
      setFailed(error instanceof ApiCallError ? error.code : 'INTERNAL');
    } finally {
      setBusy(false);
    }
  };

  if (made !== null) {
    const several = made.vaultCount > 1;
    const withWords = (made.recoveryWords ?? []).flatMap((words, at) => (words === null ? [] : [{ at, words: words.split(' ') }]));
    const showing = withWords[wordsAt];
    return (
      <main className="setup-screen create-screen">
        <div className="create created">
          <div className="created-head">
            <CreationBrand />
            <h1>{T.JournalVault} created</h1>
          </div>

          <dl className="created-facts">
            <div>
              <span className="created-fact-mark" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="24"
                  height="24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4H10a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4.5A1.5 1.5 0 0 1 3 15.5Z" />
                  <path d="M21 5.5A1.5 1.5 0 0 0 19.5 4H14a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h5.5a1.5 1.5 0 0 0 1.5-1.5Z" />
                </svg>
              </span>
              <dt>{several ? `${count(made.vaultCount)} journals` : `1 ${T.journal}`}</dt>
              <dd>{several ? 'Each opens with its own password' : `Created in this ${T.JournalVault}`}</dd>
            </div>
            <div>
              <span className="created-fact-mark" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="24"
                  height="24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
                  <path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13" />
                  <path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8" />
                </svg>
              </span>
              <dt>Room for about {count(made.textEntries)} entries</dt>
              <dd>{several ? `In each ${T.journal}` : 'Plenty of space to write'}</dd>
            </div>
          </dl>

          {keyOnly.length > 0 && (
            <p className="hint created-backup">
              {several
                ? `${keyOnly.join(' and ')} ${keyOnly.length === 1 ? 'has' : 'have'} a security key and no recovery words. To add a backup key, open ${keyOnly.length === 1 ? 'it' : 'each'} and go to Settings › Keys & recovery.`
                : `This ${T.journal} has a security key and no recovery words. To add a backup key, open the ${T.journal} and go to Settings › Keys & recovery.`}
            </p>
          )}

          <LongTermAccess heading="h2">
            <p className="hint">
              {T.App} uses a documented file format. If you ever need it, you can save the format
              notes needed to open this {T.JournalVault} without {T.App}. Keep a copy somewhere other than
              beside the {T.JournalVault}.
            </p>
            <p className="hint">
              You can also find this later in Settings under Backup.
            </p>
          </LongTermAccess>

          <div className="actions created-actions">
            <button type="button" className="emphasis" disabled={showing !== undefined} onClick={() => onCreated(made)}>
              Open {T.Journal}
            </button>
            <button type="button" disabled={showing !== undefined} onClick={onCancel}>
              Close
            </button>
          </div>
        </div>

        {showing !== undefined && (
          <RecoveryWordsShown
            key={showing.at}
            words={showing.words}
            {...(several ? { label: `${T.Journal} ${String(showing.at + 1)}` } : {})}
            onDone={() => setWordsAt((n) => n + 1)}
          />
        )}
        <AppFoot />
      </main>
    );
  }

  if (options === undefined) {
    return (
      <main className="setup-screen create-screen">
        <header className="shell-bar">
          <ol className="timeline" aria-label="Steps">
            {STEPS.map((name, index) => (
              <li key={name} className="tl-step to-do">
                <span className="tl-row">
                  <span className="tl-name">
                    {index + 1}. {name}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </header>

        <div className="create wizard">
          <h1>New {T.JournalVault}</h1>
          <section>
            <p>{failed === '' ? 'Loading…' : 'Could not load the sizing options.'}</p>
          </section>
          <div className="actions">
            <button type="button" onClick={onCancel}>
              Back
            </button>
          </div>
        </div>
        <AppFoot />
      </main>
    );
  }

  if (busy) {
    const sealing = progress !== null && progress.phase === 'sealing';
    const percent = Math.round((progress?.fraction ?? 0) * 100);
    const measured = !sealing && progress !== null && percent > 0;
    return (
      <main className="setup-screen create-screen">
        <div className="create creating-step">
          <CreationBrand />
          <h1>Creating your {T.JournalVault}</h1>
          <div className="creating">
            <p className="creating-phase" role="status">
              {sealing && progress.waitingForTouch === true
                ? 'Touch your security key.'
                : sealing && progress.vaultsSealed >= progress.vaultCount
                  ? 'Finishing up…'
                  : sealing
                    ? `Setting up ${T.journal} ${String(Math.min(progress.vaultsSealed + 1, progress.vaultCount))} of ${String(progress.vaultCount)}…`
                    : measured
                      ? `Writing the ${T.JournalVault}…`
                      : `Preparing your ${T.JournalVault}…`}
            </p>
            {sealing ? (
              <div className="creating-meter">
                <div className="bar waiting">
                  <div className="fill" />
                </div>
              </div>
            ) : (
              <div className="creating-meter">
                <div
                  className={`bar${measured ? '' : ' waiting'}`}
                  role="progressbar"
                  aria-label={`Writing the ${T.JournalVault} file`}
                  aria-valuenow={measured ? percent : undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="fill" style={measured ? { width: `${String(percent)}%` } : undefined} />
                </div>
                {measured && <span className="creating-percent">{percent}%</span>}
                {measured && percent >= 100 && (
                  <span className="creating-done">
                    <TickMark />
                  </span>
                )}
              </div>
            )}
            <p className="hint">
              {sealing && progress.waitingForTouch !== true && progress.vaultsSealed < progress.vaultCount
                ? 'Each one is slow on purpose, so a password is slow to guess.'
                : 'This may take a few minutes.'}
            </p>
            <CreatingStages
              at={!sealing ? 'writing' : progress.vaultsSealed >= progress.vaultCount ? 'finishing' : 'journals'}
              journals={progress?.vaultCount ?? drafts.length}
            />
            <p className="warn creating-warn">
              <InfoMark /> Keep this window open until creation finishes.
            </p>
          </div>
        </div>
        <AppFoot />
      </main>
    );
  }

  const leavable = (from: number): boolean =>
    from === 0
      ? chosen !== undefined
      : from === 1
        ? path !== '' && showing !== 'checking' && showing !== 'blocked'
        : from === 2
          ? journalsReady
          : from === 3
            ? complete
            : complete && recorded;

  const canGoOn = leavable(page);

  const goTo = (next: Page): void => {
    setPage(next);
    setFurthest((far) => (next > far ? next : far));
  };

  const reachable = (index: number): boolean => {
    if (index === step) return false;
    if (index < step) return true;
    const target = FIRST_PAGE[index]!;
    if (target > furthest) return false;
    for (let at = page; at < target; at++) if (!leavable(at)) return false;
    return true;
  };

  const parts = PARTS[step];

  return (
    <main className="setup-screen create-screen">
      <header className="shell-bar">
        <ol className="timeline" aria-label="Steps">
          {STEPS.map((name, index) => {
            const mark = markOf(index, step);
            const inner = (
              <>
                {mark === 'done' && (
                  <span className="tl-mark" aria-hidden="true">
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M5 12.5 10 17.5 19 7" />
                    </svg>
                  </span>
                )}
                <span className="tl-name">
                  {index + 1}. {name}
                </span>
              </>
            );
            return (
              <li key={name} className={`tl-step ${mark}`} aria-current={mark === 'on' ? 'step' : undefined}>
                {reachable(index) ? (
                  <button type="button" className="tl-row tl-go" onClick={() => goTo(FIRST_PAGE[index]!)}>
                    {inner}
                  </button>
                ) : (
                  <span className="tl-row">{inner}</span>
                )}
              </li>
            );
          })}
        </ol>
      </header>

      <div className="create wizard">
        {parts !== undefined && (
          <ol className="step-parts" aria-label={`Parts of ${STEPS[step]}`}>
            {parts.map((part) => (
              <li key={part.page} aria-current={part.page === page ? 'step' : undefined}>
                {part.page < page ? (
                  <button type="button" className="step-pill" onClick={() => goTo(part.page)}>
                    {part.label}
                  </button>
                ) : (
                  <span className={`step-pill${part.page === page ? ' on' : ''}`}>{part.label}</span>
                )}
              </li>
            ))}
          </ol>
        )}

        {page >= 2 && <h1>New {T.JournalVault}</h1>}

        <section>
          {page <= 1 && (
            <>
              <div className="step-head">
                <span className="step-head-mark" aria-hidden="true">
                  <WrenmiMark height={84} />
                </span>
                <div>
                  <h1>Create {T.JournalVault}</h1>
                  <p>
                    A <strong>single file</strong> that holds one or more {T.journals}. Each {T.journal} has its
                    own password and opens separately.
                  </p>
                </div>
              </div>
              <hr className="step-rule" />
            </>
          )}

          {page === 0 && (
            <>
              <StepPart n="1.1" title="Choose a size" hint={<>How much room the {T.JournalVault} has.</>} />
              <ul className="size-cards">
                {options.presets.map((option) => (
                  <li key={option.id} className={presetId === option.id ? 'on' : undefined}>
                    <label>
                      <input
                        type="radio"
                        name="preset"
                        className="sr-only"
                        value={option.id}
                        checked={presetId === option.id}
                        onChange={() => setPresetId(option.id)}
                      />
                      {option.id === options.defaultPresetId && (
                        <span className="preset-tag">Recommended</span>
                      )}
                      <SizeCheck />
                      <SizeIcon id={option.id} />
                      <span className="preset-name">{option.displayName}</span>
                      <span className="preset-detail">{option.detail}</span>
                      <SizeFigures size={option} />
                    </label>
                  </li>
                ))}
                {custom !== undefined && (
                  <li className={presetId === CUSTOM ? 'on' : undefined}>
                    <label>
                      <input
                        type="radio"
                        name="preset"
                        className="sr-only"
                        value={CUSTOM}
                        checked={presetId === CUSTOM}
                        onChange={() => setPresetId(CUSTOM)}
                      />
                      <SizeCheck />
                      <SizeIcon id={CUSTOM} />
                      <span className="preset-name">Custom</span>
                      <span className="preset-detail">Pick a size</span>
                    </label>
                    <SizeSlider
                      stops={options.customSizes.map((stop) => stop.containerBytes)}
                      index={customIndex}
                      label={`${T.JournalVault} size`}
                      onChange={(next) => {
                        setCustomIndex(next);
                        setPresetId(CUSTOM);
                      }}
                      onFocus={() => setPresetId(CUSTOM)}
                    />
                    <SizeFigures size={custom} />
                  </li>
                )}
              </ul>
              <Callout tone="info" title="You can make it larger later, but never smaller." />
            </>
          )}

          {page === 1 && (
            <>
              <StepPart n="1.2" title="Save location" hint={<>Choose where to save the {T.JournalVault}.</>}>
                <SaveLocation
                  path={path}
                  kind="container"
                  showing={showing}
                  destination={destination}
                  note={<KeptCopiesNote transport={transport} path={path} />}
                  onPick={
                    canChooseNewContainer()
                      ? () => {
                          void chooseNewContainer()?.then((chosen) => {
                            if (chosen !== null && chosen !== undefined) adviseOn(chosen);
                          });
                        }
                      : undefined
                  }
                  onType={adviseOn}
                  mark={(size) => <FolderMark size={size} />}
                  pickLabel="Select save location…"
                  pickAgainLabel="Select different save location…"
                  empty={
                    <span className="required-note">
                      <InfoMark /> Required to continue
                    </span>
                  }
                  sizeLine={chosen === undefined ? T.JournalVault : `${mb(chosen.containerBytes)} ${T.JournalVault}`}
                  unknownDetail="This place could not be checked in advance. Creating may still work."
                  tooLarge={(needed) =>
                    `This drive is formatted as FAT32, which cannot hold a file larger than 4 GB, and this ${
                      T.JournalVault
                    } can be up to ${mb(needed)}. Choose a smaller size, or another drive.`
                  }
                  noRoom={(needed, free) =>
                    `Not enough free disk space. A ${
                      chosen === undefined ? '' : mb(chosen.containerBytes) + ' '
                    }${T.JournalVault} needs up to ${mb(needed)}${
                      free === null ? '' : `, and about ${mb(free)} is free here`
                    }.`
                  }
                />

                {advice !== undefined && advice.verdict !== 'ok' ? (
                  <p className={`advice advice-${advice.verdict}`} role="status">
                    {adviceText(advice)}
                  </p>
                ) : null}
                <p className="hint">Name can be anything. No file extension is required.</p>
              </StepPart>
            </>
          )}

          {page === 2 && (
            <>
              <h2>{HEADINGS[1]}</h2>
              <p>
                Each {T.journal} has its own password. The password you enter determines which {T.journal}{' '}
                opens.
              </p>
              <p className="hint">{T.App} does not store which password belongs to which {T.journal}.</p>

              {drafts.map((draft, index) => (
                <fieldset key={index} className="new-journal">
                  <legend>
                    {T.Journal} {index + 1}
                  </legend>
                  {index > 0 ? (
                    <button
                      type="button"
                      className="remove-journal"
                      aria-label={`Remove ${T.journal} ${String(index + 1)}`}
                      onClick={() => {
                        if (draft.key !== null) dropKey(draft.keySlot);
                        if (draft.words) dropWords(draft.keySlot);
                        setDrafts((current) => current.filter((_, i) => i !== index));
                      }}
                    >
                      <CrossMark />
                      Remove
                    </button>
                  ) : null}
                  <div className="new-journal-body">
                    <div className="new-journal-field">
                      <label>
                        Password
                        <PasswordInput
                          value={draft.password}
                          autoComplete="new-password"
                          spellCheck={false}
                          onChange={(e) =>
                            setDrafts((current) =>
                              current.map((d, i) => (i === index ? { ...d, password: e.target.value } : d)),
                            )
                          }
                        />
                      </label>
                      <PasswordStrength password={draft.password} />
                    </div>
                    <div className="new-journal-field">
                      <label>
                        Confirm password
                        <PasswordInput
                          value={draft.confirm}
                          autoComplete="new-password"
                          spellCheck={false}
                          onChange={(e) =>
                            setDrafts((current) =>
                              current.map((d, i) => (i === index ? { ...d, confirm: e.target.value } : d)),
                            )
                          }
                        />
                      </label>
                      {draft.confirm !== '' && draft.confirm !== draft.password ? (
                        <p className="mismatch" role="alert">
                          These passwords do not match.
                        </p>
                      ) : null}
                    </div>
                    <div className="new-journal-options">
                      <div className="journal-toggle">
                        <span className="journal-toggle-mark" aria-hidden="true">
                          <WordsMark />
                        </span>
                        <span className="journal-toggle-text">
                          <label htmlFor={`${formId}-words-${String(index)}`} className="choice-label">
                            Recovery words
                          </label>
                          <span className="hint" id={`${formId}-words-say-${String(index)}`}>
                            Open this {T.journal} if you forget the password. Optional, but recommended.
                          </span>
                          {draft.words && (
                            <span className="journal-chip">
                              <TickMark />
                              24 words, checked
                            </span>
                          )}
                        </span>
                        <input
                          id={`${formId}-words-${String(index)}`}
                          type="checkbox"
                          role="switch"
                          className="switch"
                          checked={draft.words}
                          disabled={wordsFor !== null}
                          aria-describedby={`${formId}-words-say-${String(index)}`}
                          onChange={(e) => {
                            if (e.target.checked) makeWords(draft.keySlot);
                            else setTurningOff({ what: 'words', slot: draft.keySlot });
                          }}
                        />
                      </div>
                      <div className="journal-toggle">
                        <span className="journal-toggle-mark" aria-hidden="true">
                          <KeyMark />
                        </span>
                        <span className="journal-toggle-text">
                          <label htmlFor={`${formId}-key-${String(index)}`} className="choice-label">
                            Security key
                          </label>
                          <span className="hint" id={`${formId}-key-say-${String(index)}`}>
                            Needed with the password to open this {T.journal}.
                          </span>
                          {draft.key !== null && (
                            <span className="journal-key-done">
                              <span className="journal-chip">
                                <TickMark />
                                {keyChip(draft.key.model, draft.keyName)}
                              </span>
                              <button type="button" className="link" onClick={() => setSettingUp(draft.keySlot)}>
                                Change
                              </button>
                            </span>
                          )}
                        </span>
                        <input
                          id={`${formId}-key-${String(index)}`}
                          type="checkbox"
                          role="switch"
                          className="switch"
                          checked={draft.key !== null}
                          aria-describedby={`${formId}-key-say-${String(index)}`}
                          onChange={(e) => {
                            if (e.target.checked) setSettingUp(draft.keySlot);
                            else setTurningOff({ what: 'key', slot: draft.keySlot });
                          }}
                        />
                      </div>
                    </div>
                    {draft.key !== null && !draft.words && (
                      <p className="journal-warn">
                        <WarnTriangle />
                        If this key is lost, this {T.journal} cannot be opened. Turn on recovery words, or add a second
                        key in Settings after creating it.
                      </p>
                    )}
                  </div>
                </fieldset>
              ))}

              {unreachable.length > 0 && (
                <div className="mismatch" role="alert">
                  <p>{`Each ${T.journal} needs its own password.`}</p>
                  <p className="hint">
                    {`A password with your security key counts as different from the password alone. So one ${T.journal} can use the password, and one other can use the same password with the key.`}
                  </p>
                </div>
              )}
              {anyKey && (
                <p className="hint">
                  {`A ${T.journal} that requires a key opens only with its password and that key, or its recovery words. To add backup keys, open the ${T.journal} afterwards and add them in Settings.`}
                </p>
              )}

              {drafts.length < options.maxVaults && (
                <>
                  <button
                    type="button"
                    className="add-journal"
                    onClick={() => setDrafts((current) => [...current, emptyDraft(freeSlot(current))])}
                  >
                    <span aria-hidden="true">+</span> Add another {T.journal} (up to {options.maxVaults})
                  </button>
                  <ul className="journal-slots" aria-hidden="true">
                    {Array.from({ length: options.maxVaults - drafts.length }, (_, i) => (
                      <li key={i}>
                        <SlotMark />
                        <span>
                          <strong>
                            {T.Journal} {drafts.length + i + 1}
                          </strong>
                          <span>Available</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {drafts.length >= options.maxVaults && (
                <p className="hint">
                  {T.AJournalVault} holds up to {options.maxVaults} {T.journals}.
                </p>
              )}

              <div className="recover-warning">
                <h3>
                  <WarnMark />
                  Passwords cannot be recovered
                </h3>
                <ul>
                  <li>There is no password reset or recovery service.</li>
                  <li>
                    If you forget {T.aJournal} password and it has no recovery words, nobody (including the makers
                    of {T.App}) can open that {T.journal}.
                  </li>
                  <li>Recovery words can be added to each {T.journal} later, in Settings › Keys &amp; recovery.</li>
                  <li>Security keys can be added there too, once the {T.journal} is created.</li>
                </ul>
              </div>
            </>
          )}

          {page === 3 && (
            <>
              <h2>Review</h2>
              <p className="lede">Check the details below before continuing.</p>
              <dl className="review">
                <div>
                  <dt>File</dt>
                  <dd>
                    {path === '' ? 'not chosen' : path.split(/[\\/]/).pop()}
                    <button type="button" className="link" onClick={() => goTo(1)}>
                      Change
                    </button>
                  </dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>
                    {chosen === undefined
                      ? 'not chosen'
                      : `${chosen.displayName} · about ${mb(chosen.containerBytes)}`}
                    <button type="button" className="link" onClick={() => goTo(0)}>
                      Change
                    </button>
                  </dd>
                </div>
                <div>
                  <dt>{T.Journals}</dt>
                  <dd>
                    {one ? `one ${T.journal}` : `${count(drafts.length)} journals`}
                    <button type="button" className="link" onClick={() => goTo(2)}>
                      Change
                    </button>
                  </dd>
                </div>
              </dl>

              <Callout
                tone="info"
                title="Before you create it"
                list={[
                  one ? `The ${T.journal} opens with its password.` : `Each ${T.journal} opens with its own password.`,
                  `${T.App} cannot reset lost passwords.`,
                  `You will save the ${one ? 'password' : 'passwords'} on the next screen.`,
                ]}
              />
            </>
          )}

          {page === 4 && (
            <>
              <h2>{one ? 'Save your password' : 'Save your passwords'}</h2>
              <div className="passwords">
                <p>
                  <strong>
                    This is the last time your {one ? 'password' : 'passwords'} will be shown.
                  </strong>
                </p>
                <p>
                  {T.App} cannot reset or recover {one ? 'it' : 'them'}. Without a{' '}
                  {T.journal}&rsquo;s password, that {T.journal} can only be opened with its recovery words, if it has them.
                </p>
                <p>
                  Save {one ? 'it' : 'them'} now in a password manager, or write{' '}
                  {one ? 'it' : 'them'} down and keep {one ? 'it' : 'them'} somewhere safe.
                </p>

                {!one && (
                  <div className="row">
                    <button
                      type="button"
                      onClick={() =>
                        setRevealed(
                          revealed.size === drafts.length
                            ? new Set()
                            : new Set(drafts.map((_, index) => index)),
                        )
                      }
                    >
                      {revealed.size === drafts.length ? 'Hide all' : 'Show all'}
                    </button>
                  </div>
                )}

                <ul className="password-list">
                  {drafts.map((draft, index) => (
                    <li key={index}>
                      <span className="password-which">
                        {T.Journal} {index + 1}
                      </span>
                      <dl className="password-facts">
                        <div>
                          <dt>Password</dt>
                          <dd>
                            <span className="password-value">
                              {revealed.has(index) ? draft.password : '•'.repeat(12)}
                            </span>
                            <button
                              type="button"
                              aria-label={
                                one
                                  ? undefined
                                  : `${revealed.has(index) ? 'Hide' : 'Show'} journal ${index + 1}`
                              }
                              onClick={() =>
                                setRevealed((current) => {
                                  const next = new Set(current);
                                  if (!next.delete(index)) next.add(index);
                                  return next;
                                })
                              }
                            >
                              {revealed.has(index) ? 'Hide' : 'Show'}
                            </button>
                          </dd>
                        </div>
                        <div>
                          <dt>Recovery words</dt>
                          <dd>{draft.words ? 'Yes' : 'No'}</dd>
                        </div>
                        <div>
                          <dt>Security key</dt>
                          <dd>
                            {draft.key === null ? 'No' : draft.keyName.trim() === '' ? 'Yes' : `Yes, “${draft.keyName.trim()}”`}
                          </dd>
                        </div>
                      </dl>
                    </li>
                  ))}
                </ul>

                <label className="row recorded">
                  <input
                    type="checkbox"
                    checked={recorded}
                    onChange={(e) => setRecorded(e.currentTarget.checked)}
                  />
                  <span>
                    I have saved {one ? 'this password' : 'these passwords'} somewhere safe.
                  </span>
                </label>
              </div>

              <p className="warn">
                Creating this{chosen === undefined ? '' : ` ${mb(chosen.containerBytes)}`} {T.JournalVault} may
                take a few minutes. <strong>Once creation starts, it cannot be cancelled.</strong>
              </p>
            </>
          )}
        </section>

        <div className="actions wizard-actions">
          {page > 0 && (
            <button type="button" onClick={() => goTo((page - 1) as Page)}>
              Back
            </button>
          )}
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          {page < LAST_PAGE ? (
            <button
              type="button"
              className="emphasis"
              disabled={!canGoOn}
              onClick={() => goTo((page + 1) as Page)}
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              className="emphasis"
              disabled={!canGoOn}
              onClick={() => void create()}
            >
              Create {T.JournalVault}
            </button>
          )}
        </div>
        {wordsFor !== null && (
          <RecoveryWordsShown
            words={wordsFor.words}
            intro={
              <>
                <p>
                  Recovery words are a list of ordinary words that work like a spare key. If you ever forget
                  this {T.journal}'s password, typing these words in order opens the {T.journal} without it.
                </p>
                <p>
                  They are optional. You can skip them now and make them whenever you like after the {T.journal}{' '}
                  is created, in Settings › Keys &amp; recovery.
                </p>
              </>
            }
            {...(one ? {} : { label: `${T.Journal} ${String(drafts.findIndex((d) => d.keySlot === wordsFor.slot) + 1)}` })}
            onDone={() => {
              setDraft(wordsFor.slot, (d) => ({ ...d, words: true }));
              setWordsFor(null);
            }}
            onCancel={() => {
              dropWords(wordsFor.slot);
              setWordsFor(null);
            }}
          />
        )}
        {settingUp !== null && (
          <KeySetup
            transport={transport}
            title="Set up a security key"
            findKey={async () => {
              const got = await call<PresentKeyResponse>(transport, 'GET', '/keys/present');
              return got.several === true ? 'several' : got.present;
            }}
            setUp={async (choice) => {
              await call(transport, 'POST', '/vault/create/draft/key', {
                journal: settingUp,
                ...(choice.pin === undefined ? {} : { keyPin: choice.pin }),
              });
            }}
            touches={2}
            name={drafts.find((d) => d.keySlot === settingUp)?.keyName ?? ''}
            onReady={(_choice, present, name) => {
              const slot = settingUp;
              setDraft(slot, (d) => ({ ...d, key: { model: keyModel(present).name }, keyName: name }));
              setSettingUp(null);
            }}
            onCancel={() => setSettingUp(null)}
          />
        )}
        {turningOff !== null && (
          <TurnOff
            what={turningOff.what}
            onKeep={() => setTurningOff(null)}
            onTurnOff={() => {
              if (turningOff.what === 'words') dropWords(turningOff.slot);
              else dropKey(turningOff.slot);
              setTurningOff(null);
            }}
          />
        )}

        {failed !== '' ? (
          <p className="failed" role="alert">
            {failed === 'VAULT_UNLOCKED' ? (
              `Close the ${T.journal} you have open before creating another ${T.JournalVault}.`
            ) : (
              <>
                The {T.JournalVault} could not be created. {causeOf(failed) ?? NO_CAUSE} <SaveDetails />
              </>
            )}
          </p>
        ) : null}
      </div>
      <AppFoot />
    </main>
  );
}

export function sharedPasswordsUnreachable(journals: readonly { password: string; withKey: boolean }[]): string[] {
  const groups = new Map<string, boolean[]>();
  for (const { password, withKey } of journals) {
    if (password === '') continue;
    groups.set(password, [...(groups.get(password) ?? []), withKey]);
  }
  return [...groups.entries()]
    .filter(([, keys]) => keys.length > 2 || (keys.length === 2 && keys[0] === keys[1]))
    .map(([password]) => password);
}

export function keyChip(model: string, name: string): string {
  const short = model.replace(/^your /, '');
  return name.trim() === '' ? short.charAt(0).toUpperCase() + short.slice(1) : `${name.trim()} (${short})`;
}

function TurnOff({ what, onKeep, onTurnOff }: { what: 'words' | 'key'; onKeep: () => void; onTurnOff: () => void }) {
  const words = what === 'words';
  const title = words ? 'Turn off recovery words?' : 'Turn off the security key?';
  return (
    <div className="scrim">
      <div className="ingest-prompt card" role="alertdialog" aria-modal="true" aria-label={title}>
        <h2 className="confirm-title">{title}</h2>
        <p>
          {words
            ? `The 24 words you were shown will not open this ${T.journal}. If you turn them on again, you will get new words.`
            : `This ${T.journal} will open with its password alone. Nothing is changed on the key itself. To use it again, you set it up again.`}
        </p>
        <div className="row modal-actions">
          <button type="button" className="emphasis" autoFocus data-escape onClick={onKeep}>
            {words ? 'Keep recovery words' : 'Keep the key'}
          </button>
          <button type="button" className="secondary" onClick={onTurnOff}>
            Turn off
          </button>
        </div>
      </div>
    </div>
  );
}

function WordsMark() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="4" width="17" height="16" rx="2" />
      <path d="M7.5 9h.01M7.5 12h.01M7.5 15h.01M11 9h5.5M11 12h5.5M11 15h5.5" />
    </svg>
  );
}

function WarnTriangle() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 3.9 2.5 17.5A2 2 0 0 0 4.2 20.5h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4M12 17h.01" />
    </svg>
  );
}

function KeyMark() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <g transform="rotate(40 12 12)">
        <rect x="8.5" y="8" width="7" height="12" rx="3" />
        <path d="M10 8V3.5h4V8M11.3 5.2h.01M12.7 5.2h.01" />
      </g>
    </svg>
  );
}
