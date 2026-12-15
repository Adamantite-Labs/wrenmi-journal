import { useEffect, useState, type ReactNode } from 'react';

import type { DestinationCheckResponse } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';
import { mb } from './format.js';

export type Destination =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ok'; freeBytes: number | null }
  | {
      state: 'blocked';
      why: Exclude<DestinationCheckResponse['verdict'], 'ok'>;
      freeBytes: number | null;
      neededBytes: number;
      fileLimitBytes: number | null;
    }
  | { state: 'unknown' };

export type Showing = 'checking' | 'ok' | 'blocked' | 'unknown';

export type DestinationKind = 'container' | 'file' | 'folder';

export function useDestinationCheck(
  transport: Transport,
  path: string,
  bytes: number | undefined,
  kind: DestinationKind,
): { destination: Destination; showing: Showing } {
  const [destination, setDestination] = useState<Destination>({ state: 'idle' });

  useEffect(() => {
    if (path === '' || bytes === undefined) {
      setDestination({ state: 'idle' });
      return;
    }
    setDestination({ state: 'checking' });
    let live = true;
    const timer = setTimeout(() => {
      void call<DestinationCheckResponse>(transport, 'POST', '/vault/destination-check', {
        path,
        containerBytes: Math.max(1, bytes),
        ...(kind === 'container' ? {} : { kind }),
      })
        .then((answer) => {
          if (!live) return;
          setDestination(
            answer.verdict === 'ok'
              ? { state: 'ok', freeBytes: answer.freeBytes }
              : {
                  state: 'blocked',
                  why: answer.verdict,
                  freeBytes: answer.freeBytes,
                  neededBytes: answer.neededBytes,
                  fileLimitBytes: answer.fileLimitBytes ?? null,
                },
          );
        })
        .catch(() => {
          if (live) setDestination({ state: 'unknown' });
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path, bytes, kind, transport]);

  return { destination, showing: destination.state === 'idle' ? 'checking' : destination.state };
}

export function placeUsable(path: string, showing: Showing): boolean {
  return path !== '' && (showing === 'ok' || showing === 'unknown');
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).pop() ?? '';
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export function FolderMark({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} strokeWidth={size > 20 ? 1.6 : 1.7} {...stroke}>
      <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function InfoMark({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} strokeWidth={1.7} aria-hidden="true" {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.8v.2" />
    </svg>
  );
}

export function FileMark({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} strokeWidth={size > 20 ? 1.6 : 1.7} {...stroke}>
      <path d="M18 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
      <path d="M13 3v5h5" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}

export function ZipMark({ size = 18, locked = false }: { size?: number; locked?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} strokeWidth={size > 20 ? 1.6 : 1.7} {...stroke}>
      {locked ? (
        <>
          <path d="M12.5 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v4" />
          <path d="M13 3v5h5" />
          <rect x="14.5" y="16.5" width="7" height="5" rx="1" />
          <path d="M16 16.5V15a2 2 0 0 1 4 0v1.5" />
        </>
      ) : (
        <>
          <path d="M18 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
          <path d="M13 3v5h5" />
        </>
      )}
      <path d="M9 4h1M8 6h1M9 8h1M8 10h1" />
      <rect x="7.5" y="12" width="3" height="4" rx="0.8" />
    </svg>
  );
}

export function SaveLocation({
  path,
  kind,
  showing,
  destination,
  onPick,
  onType,
  mark,
  pickLabel,
  pickAgainLabel,
  sizeLine,
  noRoom,
  tooLarge,
  unknownDetail = 'This place could not be checked in advance. Saving may still work.',
  cannotPick = 'This build cannot open a file dialog.',
  action,
  owed,
  note,
  empty = 'No location selected',
}: {
  path: string;
  kind: DestinationKind;
  showing: Showing;
  destination: Destination;
  onPick: (() => void) | undefined;
  onType?: ((path: string) => void) | undefined;
  mark: (size: number) => ReactNode;
  pickLabel: string;
  pickAgainLabel: string;
  sizeLine: string | undefined;
  noRoom?: ((neededBytes: number, freeBytes: number | null) => string) | undefined;
  tooLarge?: ((neededBytes: number) => string) | undefined;
  unknownDetail?: string;
  cannotPick?: string;
  action?: ReactNode;
  owed?: string | undefined;
  note?: ReactNode;
  empty?: ReactNode;
}) {
  const folder = kind === 'folder';
  const name = lastSegment(path);

  const detail = (): string => {
    if (showing === 'checking') {
      return folder
        ? 'Making sure the folder is empty and there is room for the files.'
        : 'Making sure the name is free and there is room for the file.';
    }
    if (showing === 'unknown') return unknownDetail;
    if (destination.state === 'blocked') {
      switch (destination.why) {
        case 'exists':
          return 'A file with this name already exists in this location.';
        case 'not-empty':
          return 'This folder is not empty. Choose an empty folder, or make a new one in the dialog.';
        case 'unwritable':
          return 'This folder cannot be written to.';
        case 'too-large':
          return tooLarge !== undefined
            ? tooLarge(destination.neededBytes)
            : `This drive is formatted as FAT32, which cannot hold a file larger than 4 GB, and this needs up to ${mb(
                destination.neededBytes,
              )}. Choose another drive.`;
        case 'no-room':
          return noRoom !== undefined
            ? noRoom(destination.neededBytes, destination.freeBytes)
            : `Not enough free disk space. This needs about ${mb(destination.neededBytes)}${
                destination.freeBytes === null ? '' : `, and about ${mb(destination.freeBytes)} is free here`
              }.`;
      }
    }
    const free = destination.state === 'ok' ? destination.freeBytes : null;
    const available = folder ? 'Folder is empty' : 'Name available';
    return free !== null
      ? `${available} · ${mb(free)} free on this disk`
      : `${available}. This system did not report how much room the disk has.`;
  };

  return (
    <div className="save-location">
      {onPick !== undefined ? (
        <div className="chooser">
          <button type="button" className="pick-place" onClick={onPick}>
            <span className="pick-mark" aria-hidden="true">
              {mark(18)}
            </span>
            {path === '' ? pickLabel : pickAgainLabel}
          </button>

          <ChosenPath path={path} empty={empty} />
        </div>
      ) : onType !== undefined ? (
        <label className="field">
          <span className="field-label">File name</span>
          <input
            value={path}
            onChange={(e) => onType(e.target.value)}
            placeholder="where to create it"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      ) : (
        <p className="failed" role="alert">
          {cannotPick}
        </p>
      )}

      {path !== '' && (
        <CheckCard
          showing={showing}
          mark={mark}
          name={name}
          sizeLine={sizeLine}
          status={
            showing === 'blocked'
              ? 'Cannot save here'
              : showing === 'checking'
                ? 'Checking this place'
                : showing === 'unknown'
                  ? 'Not checked'
                  : 'Ready to save'
          }
          detail={detail()}
          action={placeUsable(path, showing) ? action : undefined}
        >
          {owed !== undefined && placeUsable(path, showing) && <p className="destination-owed">{owed}</p>}
        </CheckCard>
      )}
      {path !== '' && note}
    </div>
  );
}

export function ChosenPath({ path, empty }: { path: string; empty: ReactNode }) {
  const name = lastSegment(path);
  return path === '' ? (
    <span className="chosen">{empty}</span>
  ) : (
    <span className="chosen" title={path}>
      <span className="chosen-folder">{path.slice(0, path.length - name.length)}</span>
      <span className="chosen-name">{name}</span>
    </span>
  );
}

export function CheckCard({
  showing,
  mark,
  name,
  sizeLine,
  status,
  detail,
  children,
  action,
}: {
  showing: Showing;
  mark: (size: number) => ReactNode;
  name: string;
  sizeLine?: string | undefined;
  status: string;
  detail: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={`destination ${showing === 'blocked' ? 'bad' : showing === 'checking' ? 'busy' : 'good'}${showing === 'ok' ? ' verified' : ''}`}
    >
      <span className="destination-mark" aria-hidden="true">
        {mark(28)}
      </span>

      <div className="destination-body">
        <p className="destination-name">{name}</p>
        {sizeLine !== undefined && <p className="destination-size">{sizeLine}</p>}

        <p className="destination-status" role="status">
          <span className="destination-icon" aria-hidden="true">
            {showing === 'blocked' ? (
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7.5v5.5" />
                <path d="M12 16.3v.2" />
              </svg>
            ) : showing === 'checking' ? null : showing === 'ok' ? (
              <svg viewBox="0 0 24 24" width="22" height="22" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" fill="currentColor" />
                <path d="M7.8 12.3 10.9 15.4 16.4 9.4" fill="none" stroke="var(--surface)" strokeWidth="2.4" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M8 12.2 11 15.2 16.2 9.4" />
              </svg>
            )}
          </span>
          {status}
        </p>

        <p className="destination-detail">{detail}</p>
        {children}
      </div>

      {action !== undefined && <div className="destination-action">{action}</div>}
    </div>
  );
}
