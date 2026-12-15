import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import * as Y from 'yjs';

import { ENTRY_META_FIELD, IMPORTED_KEY, type ImportedDetails as Details } from '@wrenmi/api-contract';

import type { ImportSourceApp } from '@wrenmi/api-contract';

import { LinkContext, linkIdsIn, type LinkTarget, type LinkWorld, type Waiting } from './entry-link.js';
import { copyText } from './copy.js';
import { T } from './terms.js';

export function importedDetailsOf(bodyState: Uint8Array): Details | null {
  if (bodyState.length === 0) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bodyState);
  } catch {
    return null;
  }
  const value = doc.getMap(ENTRY_META_FIELD).get(IMPORTED_KEY) as unknown;
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['source'] !== 'string' || typeof record['id'] !== 'string') return null;
  const fields = record['fields'];
  const links = record['links'];
  return {
    source: record['source'],
    id: record['id'],
    fields: typeof fields === 'object' && fields !== null ? (fields as Record<string, unknown>) : {},
    ...(typeof links === 'object' && links !== null ? { links: links as Record<string, string> } : {}),
  };
}

const APPS: Readonly<Record<string, ImportSourceApp>> = { 'Day One': 'dayone', Obsidian: 'obsidian', Joplin: 'joplin' };

const WAITING_IN: Readonly<Record<string, string>> = { Joplin: 'notes' };

const kindOf = (address: string): LinkTarget['kind'] => (/\/journals\/\d+\/?$/.test(address) ? 'notebook' : 'entry');

function waitingIn(bodyState: string): { readonly links: Record<string, string>; readonly source: string } | null {
  const details = importedDetailsOf(Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0)));
  return details?.links === undefined ? null : { links: details.links as Record<string, string>, source: details.source };
}

export function ImportedLinks({ bodyState, children }: { bodyState: string; children: ReactNode }) {
  const world = useContext(LinkContext);
  const kept = useMemo(() => waitingIn(bodyState), [bodyState]);
  const withAddresses = useMemo<LinkWorld | null>(() => {
    if (world === null || kept === null) return world;
    return {
      ...world,
      addressOf: (target): Waiting | null => {
        const address = kept.links[target.docId];
        return typeof address === 'string' ? { address, source: kept.source, app: APPS[kept.source] ?? null } : null;
      },
    };
  }, [world, kept]);
  return <LinkContext.Provider value={withAddresses}>{children}</LinkContext.Provider>;
}

export function WaitingLinks({ bodyState, present }: { bodyState: string; present?: ReadonlySet<string> | null }) {
  const world = useContext(LinkContext);
  const kept = useMemo(() => waitingIn(bodyState), [bodyState]);
  const saved = useMemo(() => {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0)));
    } catch {
      return new Set<string>();
    }
    return linkIdsIn(doc.getXmlFragment('body'));
  }, [bodyState]);
  const inWriting = present ?? saved;
  const [waiting, setWaiting] = useState<readonly { readonly docId: string; readonly address: string }[]>([]);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (world === null || kept === null) {
      setWaiting([]);
      return;
    }
    let current = true;
    const all = Object.entries(kept.links).filter(
      (pair): pair is [string, string] => typeof pair[1] === 'string' && inWriting.has(pair[0]),
    );
    void Promise.all(
      all.map(async ([docId, address]) => {
        const resolved = await Promise.resolve(world.resolve({ kind: kindOf(address), docId })).catch(() => null);
        return resolved?.state === 'missing' ? { docId, address } : null;
      }),
    ).then((found) => {
      if (current) setWaiting(found.filter((f): f is { docId: string; address: string } => f !== null));
    });
    return () => {
      current = false;
    };
  }, [world, kept, inWriting]);

  if (kept === null || waiting.length === 0) return null;
  const app = APPS[kept.source] ?? null;
  const many = waiting.length !== 1;
  return (
    <aside className="waiting-links" role="note" aria-label="Links not imported yet">
      <p>
        <strong>
          {String(waiting.length)} {many ? 'links' : 'link'} here {many ? 'point' : 'points'} to {kept.source}{' '}
          {WAITING_IN[kept.source] ?? T.journals} not imported yet.
        </strong>{' '}
        Import them to connect {many ? 'these links' : 'this link'}. Until then, the {many ? 'addresses are' : 'address is'} kept
        here to copy.
      </p>
      <ul>
        {waiting.map(({ docId, address }) => (
          <li key={docId}>
            <span className="waiting-kind">{kindOf(address) === 'notebook' ? `A ${T.journal}` : 'An entry'}</span>
            <span className="waiting-address">{address}</span>
            <button
              type="button"
              className="link"
              onClick={() => {
                if (copyText(address)) setCopied(docId);
              }}
            >
              {copied === docId ? 'Copied' : 'Copy'}
            </button>
          </li>
        ))}
      </ul>
      {app !== null && world?.importFrom !== undefined && (
        <button type="button" className="secondary" onClick={() => world.importFrom?.(app)}>
          Import from {kept.source}…
        </button>
      )}
    </aside>
  );
}
