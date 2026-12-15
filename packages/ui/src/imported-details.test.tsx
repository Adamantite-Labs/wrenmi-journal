// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { ENTRY_META_FIELD, IMPORTED_KEY } from '@wrenmi/api-contract';

import { WaitingLinks, importedDetailsOf } from './ImportedDetails.js';
import { LinkContext, type LinkWorld } from './entry-link.js';

afterEach(cleanup);

const MEMORIES = {
  source: 'Day One',
  id: '2A8965AA197450578AE2E2C4062FD4C4',
  fields: {
    uuid: '2A8965AA197450578AE2E2C4062FD4C4',
    starred: false,
    isPinned: true,
    isAllDay: false,
    timeZone: 'Europe/London',
    creationDevice: 'Desktop',
    creationDeviceModel: 'Brave 155',
    creationOSName: 'Linux',
    editingTime: 0,
    location: {
      latitude: 51.4769,
      longitude: -0.0005,
      administrativeArea: 'England',
      country: 'United Kingdom',
      localityName: 'Greenwich',
      placeName: 'Royal Observatory',
    },
    weather: {
      moonPhaseCode: 'waxing-gibbous',
      temperatureCelsius: 15.7,
      conditionsDescription: ' Mostly Cloudy',
      relativeHumidity: 91,
      windSpeedKPH: 11.42,
      pressureMB: 1027.1,
      sunriseDate: '1970-01-01T00:00:00Z',
      sunsetDate: '1970-01-01T00:00:00Z',
    },
    photos: [{ identifier: '408049E2BFC74446A4EF7BCA956DA17D', date: '2026-09-13T11:55:32Z' }],
    creationDeviceType: 'WebApp',
    duration: 0,
    isSketch: false,
  },
};

function stateWith(details: unknown): Uint8Array {
  const doc = new Y.Doc();
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText('words')]);
  doc.getXmlFragment('body').push([p]);
  if (details !== undefined) doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, details);
  return Y.encodeStateAsUpdate(doc);
}

describe('imported details', () => {
  it('is read from the entry’s document, and is nothing on an entry that was not imported', () => {
    expect(importedDetailsOf(stateWith(MEMORIES))).toMatchObject({ source: 'Day One', id: MEMORIES.id });
    expect(importedDetailsOf(stateWith(undefined))).toBeNull();
  });
});

describe('Not imported yet', () => {
  const THERAPY_ENTRY = 'a1'.repeat(16);
  const THERAPY_JOURNAL = 'b2'.repeat(16);
  const ARRIVED = 'c3'.repeat(16);
  const links = {
    [THERAPY_ENTRY]: 'https://dayone.me/journals/105459909551/2D3749BD4248559880FC91C8493C6376',
    [THERAPY_JOURNAL]: 'https://dayone.me/journals/105459909551',
    [ARRIVED]: 'https://dayone.me/journals/101772516587/709FB6A1622D5E23897416C00BE40988',
  };
  const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

  function stateWithLinks(): string {
    const doc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    for (const [docId, address] of Object.entries(links)) {
      const chip = new Y.XmlElement('wrenmiLink');
      chip.setAttribute('kind', /journals\/\d+$/.test(address) ? 'notebook' : 'entry');
      chip.setAttribute('docId', docId);
      p.push([chip]);
    }
    doc.getXmlFragment('body').push([p]);
    doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, { source: 'Day One', id: 'X', fields: {}, links });
    return base64(Y.encodeStateAsUpdate(doc));
  }

  it('names each link still waiting, with its address to copy, and offers the Day One import', async () => {
    const asked: string[] = [];
    const resolved: string[] = [];
    const world: LinkWorld = {
      resolve: (target) => {
        resolved.push(`${target.kind}:${target.docId}`);
        return target.docId === ARRIVED
          ? { state: 'live', title: 'Food', notebookId: null, path: [] }
          : { state: 'missing' };
      },
      follow: () => undefined,
      importFrom: (app) => asked.push(app),
    };
    render(
      <LinkContext.Provider value={world}>
        <WaitingLinks bodyState={stateWithLinks()} />
      </LinkContext.Provider>,
    );
    const note = await screen.findByRole('note', { name: 'Links not imported yet' });
    expect(note.textContent).toContain('2 links here point to Day One journals not imported yet');
    expect(note.textContent).toContain(links[THERAPY_ENTRY]);
    expect(note.textContent).toContain(links[THERAPY_JOURNAL]);
    expect(note.textContent).not.toContain(links[ARRIVED]);
    expect(resolved).toEqual(expect.arrayContaining([`notebook:${THERAPY_JOURNAL}`, `entry:${THERAPY_ENTRY}`]));
    await userEvent.click(screen.getByRole('button', { name: 'Import from Day One…' }));
    expect(asked).toEqual(['dayone']);
  });

  it('says a Joplin note link is waiting in Joplin, not missing, and offers the Joplin import', async () => {
    const target = 'c1'.repeat(16);
    const address = 'joplin://x-callback-url/openNote?id=5cf8de0cf1984453b6eadcdf3fc13244';
    const doc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    const chip = new Y.XmlElement('wrenmiLink');
    chip.setAttribute('kind', 'entry');
    chip.setAttribute('docId', target);
    p.push([chip]);
    doc.getXmlFragment('body').push([p]);
    doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, { source: 'Joplin', id: 'X', fields: {}, links: { [target]: address } });
    const asked: string[] = [];
    const world: LinkWorld = { resolve: () => ({ state: 'missing' }), follow: () => undefined, importFrom: (app) => asked.push(app) };
    render(
      <LinkContext.Provider value={world}>
        <WaitingLinks bodyState={base64(Y.encodeStateAsUpdate(doc))} />
      </LinkContext.Provider>,
    );
    const note = await screen.findByRole('note', { name: 'Links not imported yet' });
    expect(note.textContent).toContain('1 link here points to Joplin notes not imported yet');
    expect(note.textContent).toContain(address);
    await userEvent.click(screen.getByRole('button', { name: 'Import from Joplin…' }));
    expect(asked).toEqual(['joplin']);
  });

  it('follows the writing as it changes: a deleted link leaves the note, and comes back with an undo', async () => {
    const world: LinkWorld = {
      resolve: (target) => (target.docId === ARRIVED ? { state: 'live', title: 'Food', notebookId: null, path: [] } : { state: 'missing' }),
      follow: () => undefined,
    };
    const state = stateWithLinks();
    const view = (present: ReadonlySet<string>) => (
      <LinkContext.Provider value={world}>
        <WaitingLinks bodyState={state} present={present} />
      </LinkContext.Provider>
    );
    const { rerender, container } = render(view(new Set([THERAPY_ENTRY, THERAPY_JOURNAL, ARRIVED])));
    await screen.findByText(/2 links here point/);

    rerender(view(new Set([THERAPY_JOURNAL, ARRIVED])));
    await screen.findByText(/1 link here points/);
    expect(container.textContent).not.toContain(links[THERAPY_ENTRY]);

    rerender(view(new Set([ARRIVED])));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe('');

    rerender(view(new Set([THERAPY_ENTRY, THERAPY_JOURNAL, ARRIVED])));
    await screen.findByText(/2 links here point/);
    expect(container.textContent).toContain(links[THERAPY_ENTRY]);
  });

  it('is absent when every link has arrived', async () => {
    const world: LinkWorld = {
      resolve: () => ({ state: 'live', title: 'Here', notebookId: null, path: [] }),
      follow: () => undefined,
    };
    const { container } = render(
      <LinkContext.Provider value={world}>
        <WaitingLinks bodyState={stateWithLinks()} />
      </LinkContext.Provider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe('');
  });
});
