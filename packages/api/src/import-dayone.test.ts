import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { ENTRY_META_FIELD, IMPORTED_KEY, attachmentIdsIn, documentFrom, hex, importDocId, markdown, type ExportFile } from '@wrenmi/core';

import { DAY_ONE, dayOneFieldValues, isDayOneExport, journalPlaceholder, readDayOne, titleAndBody, translateText } from './import-dayone.js';
import { readZip } from './zip-read.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'markdown', 'dayone');
const membersOf = (zip: string): ExportFile[] => readZip(readFileSync(join(fixtures, zip)));

const VAULT = new Uint8Array(16).fill(3);
const idFor = (source: string): Uint8Array => importDocId(VAULT, source);

const bodyOf = (state: Uint8Array): string => markdown.stateToMarkdown(state).markdown;
const importedOf = (state: Uint8Array): { source: string; id: string; fields: Record<string, unknown>; links?: Record<string, string> } => {
  const doc = documentFrom(state);
  return doc.getMap(ENTRY_META_FIELD).get(IMPORTED_KEY) as { source: string; id: string; fields: Record<string, unknown>; links?: Record<string, string> };
};

describe('recognising a Day One export', () => {
  it('knows each of the real exports by its content', () => {
    for (const zip of ['selected-entries-with-media.zip', 'selected-entries-without-media.zip', 'whole-journal-with-media.zip']) {
      expect(isDayOneExport(membersOf(zip)), zip).toBe(true);
    }
  });

  it('does not take a Wrenmi Journal export, or a JSON file that is something else, for one', () => {
    const json = (path: string, value: unknown): ExportFile => ({ path, bytes: new TextEncoder().encode(JSON.stringify(value)) });
    expect(isDayOneExport([json('journal.json', { format: 'wrenmi-export', version: 1, entries: [] })])).toBe(false);
    expect(isDayOneExport([json('notes.json', { entries: [{ uuid: 'x' }] })])).toBe(false);
    expect(isDayOneExport([])).toBe(false);
  });
});

describe('a Day One export, read', () => {
  const journal = readDayOne(membersOf('selected-entries-with-media.zip'), idFor);
  const byTitle = (title: string) => journal.entries.find((e) => e.title === title)!;

  it('makes a notebook of each journal, named as Day One names it', () => {
    expect(journal.notebooks.map((n) => n.title)).toEqual(['Journal']);
    expect(journal.entries.every((e) => e.notebookId === journal.notebooks[0]!.id)).toBe(true);
  });

  it('takes a first-line heading as the title, and leaves it out of the body', () => {
    const entry = byTitle('Another title goes here');
    expect(bodyOf(entry.bodyState)).not.toContain('Another title goes here');
    expect(bodyOf(entry.bodyState)).toMatch(/^body of another title here\./);
  });

  it('gives each entry an id keyed to this vault, the same on every read, and not Day One’s', () => {
    const again = readDayOne(membersOf('selected-entries-with-media.zip'), idFor);
    expect(journal.entries.map((e) => hex(e.docId))).toEqual(again.entries.map((e) => hex(e.docId)));
    const elsewhere = readDayOne(membersOf('selected-entries-with-media.zip'), (s) => importDocId(new Uint8Array(16).fill(4), s));
    expect(hex(elsewhere.entries[0]!.docId)).not.toBe(hex(journal.entries[0]!.docId));
    expect(journal.entries.map((e) => hex(e.docId))).not.toContain('320f7619a3bb5bb190ee6d53c40836dd');
  });

  it('keeps its dates and tags', () => {
    const entry = byTitle('title of the journal goes here (with image)');
    expect(entry.createdAt).toBe(Date.parse('2026-09-22T13:16:00Z'));
    expect(entry.updatedAt).toBe(Date.parse('2026-10-23T06:15:12Z'));
    expect([...entry.tags]).toEqual(['another tag', 'earth day', 'tag 3']);
  });

  it('puts each picture where it sat, named by its photo’s identifier, with its file in the export', () => {
    const entry = byTitle('title of the journal goes here (with image)');
    expect(attachmentIdsIn(entry.bodyState)).toEqual(['a2659c00fc764e56b58270d4dde6d036']);
    const photo = journal.attachments.find((a) => a.id === 'a2659c00fc764e56b58270d4dde6d036')!;
    expect(photo).toMatchObject({ mediaType: 'image/png', path: 'photos/63a66aa9b96d8b376c0103f67855f04d.png', byteLength: 1245933 });
  });

  it('keeps nothing as written that Day One meant as its own: pictures and line breaks are translated', () => {
    for (const entry of journal.entries) {
      expect(journal.reports.get(hex(entry.docId))!.kept, entry.title).toEqual({});
      expect(bodyOf(entry.bodyState)).not.toMatch(/dayone-moment|<br>/);
    }
  });

  it('loses no word of the text', () => {
    const raw = JSON.parse(new TextDecoder().decode(membersOf('selected-entries-with-media.zip').find((m) => m.path === 'Journal.json')!.bytes)) as {
      entries: { uuid: string; text: string }[];
    };
    for (const source of raw.entries) {
      const entry = journal.entries.find((e) => hex(e.docId) === hex(idFor(`dayone:entry:${source.uuid}`)))!;
      const words = (s: string): string =>
        markdown.skeleton(
          s.replace(
            /dayone-moment:\/\/[0-9A-F]+|https:\/\/dayone\.me\/journals\/\d+(?:\/[0-9A-Fa-f]{32})?|wrenmi:(?:entry\/|notebook\/)?[0-9a-f]+|<br>/g,
            '',
          ),
        ).replace(/[[\]()<>]/g, '');
      expect(words(`# ${entry.title}\n\n${bodyOf(entry.bodyState)}`)).toBe(words(source.text));
    }
  });

  it('keeps what Wrenmi Journal has no field for, with Day One’s id, and not the text twice', () => {
    const details = importedOf(byTitle('title of the journal goes here (with image)').bodyState);
    expect(details.source).toBe(DAY_ONE);
    expect(details.id).toBe('D22245A2EF3E577999D4138277DCEAD5');
    expect(details.fields).toMatchObject({ starred: false, isPinned: false, timeZone: 'Europe/London', creationDevice: 'Desktop' });
    expect(details.fields['photos']).toHaveLength(1);
    for (const mapped of ['text', 'richText', 'tags', 'creationDate', 'modifiedDate']) expect(details.fields).not.toHaveProperty(mapped);
  });
});

describe('Memories: a whole journal, with location and weather', () => {
  const journal = readDayOne(membersOf('whole-journal-with-media.zip'), idFor);

  it('titles an entry with no heading by its first line, and keeps that line in the body', () => {
    const entry = journal.entries.find((e) => e.title.startsWith('memories journal with location and temperature 2222222'))!;
    expect(bodyOf(entry.bodyState)).toMatch(/^memories journal with location and temperature 2222222!/);
  });

  it('keeps the place and the weather as Day One recorded them', () => {
    const details = importedOf(journal.entries[0]!.bodyState);
    expect(details.fields['location']).toMatchObject({ placeName: 'Royal Observatory', country: 'United Kingdom', latitude: 51.4769 });
    expect(details.fields['weather']).toMatchObject({ weatherCode: 'clear', relativeHumidity: expect.any(Number) });
  });
});

describe('links between Day One entries', () => {
  it('become entry links when both entries come in together, and a journal link its notebook', () => {
    const both = [...membersOf('selected-entries-with-media.zip'), ...membersOf('whole-journal-with-media.zip').filter((m) => m.path.endsWith('.json'))];
    const journal = readDayOne(both, idFor);
    expect(journal.notebooks.map((n) => n.title)).toEqual(['Journal', 'Memories']);

    const linking = journal.entries.find((e) => e.title === 'Another title goes here')!;
    const target = hex(idFor('dayone:entry:61283E6C68E25A4B80193BF6B63995C3'));
    expect(bodyOf(linking.bodyState)).toContain(`<wrenmi:entry/${target}>`);
    const home = journal.entries.find((e) => hex(e.docId) === target)!.notebookId!;
    expect(bodyOf(linking.bodyState)).toContain(`<wrenmi:notebook/${home}>`);
    expect(bodyOf(linking.bodyState)).not.toContain('dayone.me');
  });

  it('become entry links even when the other entry is not in this import, keeping the address beside them', () => {
    const alone = readDayOne(membersOf('selected-entries-with-media.zip'), idFor).entries.find((e) => e.title === 'Another title goes here')!;
    const target = hex(idFor('dayone:entry:61283E6C68E25A4B80193BF6B63995C3'));
    expect(bodyOf(alone.bodyState)).toContain(`<wrenmi:entry/${target}>`);
    const placeholder = hex(journalPlaceholder(idFor, '107625201269'));
    expect(bodyOf(alone.bodyState)).toContain(`<wrenmi:notebook/${placeholder}>`);
    expect(bodyOf(alone.bodyState)).not.toContain('dayone.me');
    expect(importedOf(alone.bodyState).links).toEqual({
      [target]: 'https://dayone.me/journals/107625201269/61283E6C68E25A4B80193BF6B63995C3',
      [placeholder]: 'https://dayone.me/journals/107625201269',
    });
  });

  it('point both ways between two journals exported apart, before either is imported', () => {
    const food = readDayOne(membersOf('food-links-to-therapy.zip'), idFor).entries[0]!;
    const therapy = readDayOne(membersOf('therapy-links-to-food.zip'), idFor).entries[0]!;
    expect(bodyOf(food.bodyState)).toContain(`<wrenmi:entry/${hex(therapy.docId)}>`);
    expect(bodyOf(therapy.bodyState)).toContain(`<wrenmi:entry/${hex(food.docId)}>`);
    expect(bodyOf(food.bodyState)).toContain(`<wrenmi:notebook/${hex(journalPlaceholder(idFor, '105459909551'))}>`);
  });
});

describe('translateText and titleAndBody', () => {
  const pictures = new Set(['0123456789abcdef0123456789abcdef']);
  const t = (text: string): string => translateText(text, { pictures, entryId: (uuid) => idFor(`dayone:entry:${uuid}`) });
  it('turns Day One’s own constructs into Wrenmi Journal’s, and nothing else', () => {
    expect(t('line<br>\nnext')).toBe('line\nnext');
    expect(t('![](dayone-moment://0123456789ABCDEF0123456789ABCDEF)')).toBe('![](wrenmi:0123456789abcdef0123456789abcdef)');
    expect(t('![](dayone-moment://FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF)')).toContain('dayone-moment');
    expect(t('a <br> in the middle')).toBe('a <br> in the middle');
    const id = hex(idFor('dayone:entry:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
    for (const form of [
      '[https://dayone.me/journals/1/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA](<https://dayone.me/journals/1/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA>)',
      '<https://dayone.me/journals/1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa>',
      'dayone2://view?entryId=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ]) {
      expect(t(form)).toBe(`<wrenmi:entry/${id}>`);
    }
  });

  it('takes no title from an entry with no words', () => {
    expect(titleAndBody({ type: 'doc', content: [] })).toEqual({ title: '', content: [] });
  });
});

describe('the body as the editor will hold it', () => {
  it('is a document of only what the editor defines, with the details beside it', () => {
    const entry = readDayOne(membersOf('selected-entries-with-media.zip'), idFor).entries[0]!;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, entry.bodyState);
    expect(doc.getXmlFragment('body').length).toBeGreaterThan(0);
    expect(doc.getMap(ENTRY_META_FIELD).get(IMPORTED_KEY)).toBeDefined();
  });
});

describe('a hand-edited export', () => {
  it('names no file outside the export, whatever its photo records say', () => {
    const json = {
      metadata: { version: '1.0' },
      entries: [
        {
          uuid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          creationDate: '2026-01-01T00:00:00Z',
          text: '![](dayone-moment://BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB)',
          photos: [{ identifier: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', md5: '../../../etc/passwd', type: 'png' }],
        },
      ],
    };
    const journal = readDayOne([{ path: 'Hostile.json', bytes: new TextEncoder().encode(JSON.stringify(json)) }], idFor);
    expect(journal.attachments).toEqual([]);
    expect(markdown.stateToMarkdown(journal.entries[0]!.bodyState).markdown).toContain('dayone-moment://');
  });
});

describe('Day One details as custom field values', () => {
  it('reads place and weather into the shapes the fields hold, and keeps only a yes', async () => {
    const { PlaceValue, WeatherValue } = await import('@wrenmi/api-contract');
    const values = dayOneFieldValues({
      location: { placeName: 'Belém Tower', localityName: 'Lisbon', administrativeArea: 'Lisboa', country: 'Portugal', latitude: 38.69, longitude: -9.21 },
      weather: {
        conditionsDescription: 'Partly Cloudy',
        temperatureCelsius: 15.7,
        relativeHumidity: 72,
        windSpeedKPH: 11,
        pressureMB: 1016,
        moonPhaseCode: 'waxing-gibbous',
        sunriseDate: '1970-01-01T00:00:00Z',
      },
      starred: true,
      isPinned: false,
      timeZone: 'Europe/Lisbon',
      creationDevice: 'Phone',
      creationOSName: 'iOS',
    });
    expect(values).toEqual({
      location: { name: 'Belém Tower', locality: 'Lisbon', region: 'Lisboa', country: 'Portugal', latitude: 38.69, longitude: -9.21 },
      weather: { conditions: 'Partly Cloudy', temperatureC: 15.7, humidity: 72, windKph: 11, pressureHpa: 1016, moon: 'waxing gibbous' },
      starred: true,
      timeZone: 'Europe/Lisbon',
      device: 'Phone · iOS',
    });
    expect(PlaceValue.safeParse(values['location']).success).toBe(true);
    expect(WeatherValue.safeParse(values['weather']).success).toBe(true);
  });

  it('leaves out a coordinate that is not one, rather than writing a value the API refuses', () => {
    expect(dayOneFieldValues({ location: { latitude: 400, longitude: 10 } })).toEqual({ location: { longitude: 10 } });
    expect(dayOneFieldValues({ location: {} })).toEqual({});
  });
});

describe('Day One audio, as clips', () => {
  const ID = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const OTHER = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
  const md5 = (n: number) => String(n).repeat(32);
  const journalOf = (text: string, audios: readonly Record<string, unknown>[]) =>
    readDayOne(
      [
        {
          path: 'Sounds.json',
          bytes: new TextEncoder().encode(
            JSON.stringify({
              metadata: { version: '1.0' },
              entries: [{ uuid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', creationDate: '2026-01-01T00:00:00Z', text, audios }],
            }),
          ),
        },
        { path: `audios/${md5(1)}.m4a`, bytes: new Uint8Array(4) },
        { path: `audios/${md5(2)}.m4a`, bytes: new Uint8Array(4) },
      ],
      idFor,
    );

  it('puts a recording where the text shows it, under the name Day One gave it', () => {
    const journal = journalOf(`Before.\n\n![](dayone-moment:/audio/${ID})\n\nAfter.`, [
      { identifier: ID, md5: md5(1), format: 'm4a', fileSize: 4, title: 'Morning birds' },
    ]);
    const entry = journal.entries[0]!;
    const written = markdown.stateToMarkdown(entry.bodyState).markdown;
    expect(written).toContain(`![Morning birds](wrenmi:audio/${ID.toLowerCase()})`);
    expect(written.indexOf('Before.')).toBeLessThan(written.indexOf('wrenmi:audio/'));
    expect(written).not.toContain('dayone-moment');
    expect(journal.attachments).toEqual([
      { id: ID.toLowerCase(), mediaType: 'audio/mp4', byteLength: 4, path: `audios/${md5(1)}.m4a` },
    ]);
    expect(entry.attachments).toContain(ID.toLowerCase());
    expect(journal.reports.get(hex(entry.docId))?.unsupported.audio).toBe(0);
  });

  it('brings in a recording the text does not show, after the writing', () => {
    const journal = journalOf('Only words.', [{ identifier: OTHER, md5: md5(2), format: 'm4a', fileSize: 4 }]);
    const written = markdown.stateToMarkdown(journal.entries[0]!.bodyState).markdown;
    expect(written.trim().endsWith(`(wrenmi:audio/${OTHER.toLowerCase()})`)).toBe(true);
    expect(written.indexOf('Only words.')).toBe(0);
  });

  it('names no file outside the export, whatever an audio record says', () => {
    const journal = journalOf('', [{ identifier: ID, md5: '../../x', format: 'm4a' }]);
    expect(journal.attachments).toEqual([]);
  });
});

describe('Day One PDFs and videos, as files kept on the entry', () => {
  const PDF = 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
  const VIDEO = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
  const md5 = (n: number) => String(n).repeat(32);
  const journalOf = (text: string, entry: Record<string, unknown>) =>
    readDayOne(
      [
        {
          path: 'Papers.json',
          bytes: new TextEncoder().encode(
            JSON.stringify({ metadata: { version: '1.0' }, entries: [{ uuid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', creationDate: '2026-01-01T00:00:00Z', text, ...entry }] }),
          ),
        },
        { path: `pdfs/${md5(3)}.pdf`, bytes: new Uint8Array(4) },
        { path: `videos/${md5(4)}.mov`, bytes: new Uint8Array(4) },
      ],
      idFor,
    );

  it('puts a PDF and a video where the text shows them, and counts neither as left in Day One', () => {
    const journal = journalOf(`![](dayone-moment:/pdfAttachment/${PDF})\n\n![](dayone-moment:/video/${VIDEO})`, {
      pdfAttachments: [{ identifier: PDF, md5: md5(3), fileSize: 4, pdfName: 'Lease.pdf' }],
      videos: [{ identifier: VIDEO, md5: md5(4), type: 'mov', fileSize: 4 }],
    });
    const entry = journal.entries[0]!;
    const written = markdown.stateToMarkdown(entry.bodyState).markdown;
    expect(written).toContain(`![Lease.pdf](wrenmi:file/${PDF.toLowerCase()})`);
    expect(written).toContain(`(wrenmi:file/${VIDEO.toLowerCase()})`);
    expect(journal.attachments.map((a) => [a.path, a.mediaType]).sort()).toEqual([
      [`pdfs/${md5(3)}.pdf`, 'application/pdf'],
      [`videos/${md5(4)}.mov`, 'video/quicktime'],
    ]);
    expect(entry.attachments).toEqual(expect.arrayContaining([PDF.toLowerCase(), VIDEO.toLowerCase()]));
    expect(journal.reports.get(hex(entry.docId))?.unsupported).toEqual({ video: 0, audio: 0, pdf: 0 });
  });

  it('brings in a PDF the text does not show, after the writing', () => {
    const journal = journalOf('Only words.', { pdfAttachments: [{ identifier: PDF, md5: md5(3), fileSize: 4 }] });
    expect(markdown.stateToMarkdown(journal.entries[0]!.bodyState).markdown.trim().endsWith(`(wrenmi:file/${PDF.toLowerCase()})`)).toBe(true);
  });
});
