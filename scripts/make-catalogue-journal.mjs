#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { documentFrom, encodeState, entryToDocx, entryToOdt, markdown } from '../packages/core/dist/index.js';
import { loadArgon2id } from '../packages/container/dist/index.js';
import {
  SESSION_HEADER,
  VaultSessionManager,
  buildRoutes,
  createContainerWithVaults,
  socketPathFor,
  startApiServer,
  writeZip,
} from '../packages/api/dist/index.js';

import { dusk, lighthouse, panorama, pdf, receipt, tiles, tiny, tune, xlsxMembers } from './catalogue-media.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CATALOGUE_PASSWORDS = {
  catalogue: 'wrenmi-catalogue-journal-do-not-use-for-real-data',
  nearlyEmpty: 'wrenmi-catalogue-nearly-empty-do-not-use',
  empty: 'wrenmi-catalogue-empty-do-not-use',
};

const ANCHOR = Date.UTC(2026, 9, 30, 9, 0, 0);
const DAY = 86_400_000;
const at = (y, m, d, h = 9, min = 0) => Date.UTC(y, m - 1, d, h, min, 0);
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function client(socketPath) {
  let session = '';
  const call = (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
      const headers = {};
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(payload.byteLength);
      }
      if (session !== '') headers[SESSION_HEADER] = session;
      const req = request({ socketPath, path: `/api/v1${path}`, method, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const json = text === '' ? {} : JSON.parse(text);
          if ((res.statusCode ?? 0) >= 400) {
            reject(new Error(`${method} ${path} → ${String(res.statusCode)} ${json.error?.code ?? ''} ${json.error?.message ?? ''}`));
          } else resolve(json);
        });
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  return {
    call,
    async unlock(path, password) {
      session = '';
      const opened = await call('POST', '/vault/unlock', { path, password });
      session = opened.session;
    },
    async lock() {
      await call('POST', '/vault/lock');
      session = '';
    },
  };
}

function writer(api) {
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  const self = {
    api,
    async notebook(title, parentId = null, icon = null) {
      const { docId } = await api.call('POST', '/notebooks', { title, parentId });
      if (icon !== null) await api.call('PUT', `/notebooks/${docId}/icon`, { icon });
      return docId;
    },
    async entry(notebookId, { title, md = '', tags = [], created, updated, icon = null, fields }) {
      const { docId } = await api.call('POST', '/entries', { title, body: '', tags, notebookId });
      if (md !== '') await api.call('PUT', `/entries/${docId}/markdown`, { markdown: md, title, tags });
      if (fields !== undefined) await api.call('PATCH', `/entries/${docId}`, { fields });
      if (icon !== null) await api.call('PUT', `/entries/${docId}/icon`, { icon });
      if (created !== undefined) await api.call('PUT', `/entries/${docId}/dates`, { createdAt: created, updatedAt: updated ?? created });
      return docId;
    },
    async file(bytes, mediaType, name, extra = {}) {
      const stored = await api.call('POST', '/attachments', { mediaType, data: b64(bytes), name, storedAs: 'as-supplied', ...extra });
      return stored.blobId;
    },
    async describe(blobId, description, tags = []) {
      await api.call('PUT', `/attachments/${blobId}/details`, { description, tags });
    },
    async meta(docId, key, value) {
      const entry = await api.call('GET', `/entries/${docId}`);
      const doc = documentFrom(Buffer.from(entry.bodyState, 'base64'));
      doc.getMap('entry').set(key, value);
      await api.call('PATCH', `/entries/${docId}`, { bodyState: Buffer.from(encodeState(doc)).toString('base64') });
      await api.call('PUT', `/entries/${docId}/dates`, { createdAt: entry.createdAt, updatedAt: entry.updatedAt });
    },
  };
  return self;
}

function officeFile(kind, title, md) {
  const { state } = markdown.markdownToState(md);
  const doc = markdown.documentOf(documentFrom(state)).doc;
  const input = { title, doc, pictures: new Map(), embeds: new Map(), linkTitles: new Map() };
  return Buffer.from(writeZip(kind === 'docx' ? entryToDocx(input) : entryToOdt(input)));
}

const LOREM_DAYS = [
  'Slow morning. Coffee on the step while the street woke up.',
  'Long day at the desk; the plan held until lunch and then it did not.',
  'Walked the canal path to the market and back. Bought too many lemons.',
  'Rain all afternoon. Read in the window seat and did not mind at all.',
  'Fixed the shelf in the hall at last. Three screws and a whole year of putting it off.',
  'Dinner with friends; we stayed far later than we meant to.',
  'Quiet. Nothing to report, which is its own kind of good.',
  'Started the new notebook for the garden. Seedlings are up.',
  'A short run before work, then a long meeting that could have been a note.',
  'Bread came out flat again. The starter needs a talking-to.',
  'Wrote letters. Two of them actually got posted.',
  'Bright, cold and clear. The kind of day that makes the week worth it.',
];

const RICH = (refs) => `# Everything the editor can hold

A paragraph with **bold**, *italic*, ~~struck~~, ==highlighted==, <u>underlined</u> and \`inline code\`, a [web link](https://example.com "Example"), and a bare address, <https://example.org/a/rather/long/path/to/show/how/it/wraps>.
A second line of the same paragraph, after a line break.

## Links inside the journal

A link to another entry by its title, [[${refs.travelTitle}]], one with its own words, [the walk that started it](wrenmi:entry/${refs.walk}), one to a notebook, <wrenmi:notebook/${refs.travel}>, and one to a section of a long entry: [the second day](wrenmi:entry/${refs.trip}#${refs.tripSection}).

A wiki link to an entry that does not exist yet: [[Notes I have not written]].

## Pictures

A picture at full width:

![Hills at dusk](wrenmi:${refs.dusk})

A picture made small, ![Tiles|240](wrenmi:${refs.tiles}), sitting in a sentence.

Two side by side: ![Lighthouse|300](wrenmi:${refs.lighthouse}) ![A receipt|300](wrenmi:${refs.receipt})

A picture on the web, never fetched until asked: ![A picture on the web](https://example.com/photographs/harbour.jpg)

## Recordings and files

A voice note, ![Morning by the river](wrenmi:audio/${refs.shortClip}), and the long one:

![Evening walk, the whole way round](wrenmi:audio/${refs.longClip})

The receipt as a document: ![Receipt (March).pdf](wrenmi:file/${refs.pdf})

## Lists

- one
- two
  - two point one
  - two point two
- three

1. first
2. second
3. third

- [ ] not done yet
- [x] done
  - a note under it

## Quotes and callouts

> A quote, set apart.
>
> > And one inside it.

> [!note] A note
> A callout with a title.

> [!warning]- Folded
> A callout that starts folded.

> [!tip]
> A tip without a title.

## Code

\`\`\`js
function total(items) {
  return items.reduce((sum, item) => sum + item.amount, 0);
}
\`\`\`

---

## A table

| Thing | Count | Note |
| :--- | ---: | :---: |
| apples | 3 | green |
| pears | 10 | ripe |
| quinces | 1 | for jam |

## Maths and small type

Maths in a sentence: $e^{i\\pi} + 1 = 0$, water is H<sub>2</sub>O and a square is x<sup>2</sup>.

$$
\\int_0^1 x\\,dx = \\frac{1}{2}
$$

## Kept as written

Something the editor has no form for is kept exactly:

\`\`\`dataview
TABLE file.mtime FROM #journal
\`\`\`

## An entry shown inside this one

!<wrenmi:entry/${refs.walk}>
`;

const TRIP = `A week away, written up at the end of each day.

## Day 1: arriving

The train was late and nobody minded. The flat was up four flights of stairs and worth every one of them. Dinner was bread, cheese and a view.

## Day 2: the old town

Lost on purpose for most of the morning. Found a bookshop with a cat asleep on the poetry, and a café that served one thing and served it well.

## Day 3: the coast

An early bus to the sea. The water was too cold and we went in anyway.

## Day 4: rain

Museums, mostly. The one about clocks was better than it had any right to be.

## Day 5: leaving

Packed slowly. Bought too much at the market on the way to the station.
`;

async function fillCatalogue(api, log) {
  const w = writer(api);
  const call = api.call;

  const home = (await call('GET', '/notebooks')).notebooks[0].docId;
  await call('PUT', `/notebooks/${home}/icon`, { icon: 'emoji:📔' });
  const showcase = await w.notebook('Showcase', null, 'lucide:sparkles');
  const daily = await w.notebook('Daily log', null, 'emoji:🗓️');
  const travel = await w.notebook('Travel', null, 'emoji:🧭');
  const lisbon = await w.notebook('Lisbon, spring 2025', travel, 'emoji:🇵🇹');
  const work = await w.notebook('Work', null, 'phosphor:briefcase');
  const reading = await w.notebook('Reading', null, 'lucide:book-open');
  const longName = await w.notebook('A notebook with a very long name to see how the sidebar copes when there is no room left', null);
  let parent = await w.notebook('Home', null, 'emoji:🏡');
  const depth = ['Rooms', 'Kitchen', 'Renovation', 'Quotes', 'Builders', 'Plumbing', 'Pipes', 'Under the sink', 'The leak'];
  let deepest = parent;
  for (const title of depth) {
    parent = await w.notebook(title, parent);
    deepest = parent;
  }
  log('notebooks');

  const tagColours = { personal: 'rose', work: 'cornflower', travel: 'fern', ideas: 'saffron', health: 'jaffa', reading: 'amethyst', urgent: 'cinnabar' };
  const extraTags = ['family', 'garden', 'cooking', 'money', 'letters', 'music', 'weekend', 'friends', 'running', 'house', 'dreams', 'gratitude', 'projects', 'a tag with a much longer name than usual', 'café', 'ελληνικά'];

  const field = async (name, type, options = []) => (await call('POST', '/fields', { name, type, options })).fieldId;
  const mood = await field('Mood', 'choice', ['calm', 'busy', 'tired', 'happy']);
  const rating = await field('Rating', 'rating');
  const place = await field('Place', 'place');
  const weather = await field('Weather', 'weather');
  const steps = await field('Steps', 'number');
  const metOn = await field('Met on', 'date');
  const outdoors = await field('Outdoors', 'yesno');
  const note = await field('Note', 'text');
  const roles = await call('POST', '/fields/roles');
  log('fields');

  const duskId = await w.file(dusk(), 'image/png', 'Hills at dusk.png');
  const lighthouseId = await w.file(lighthouse(), 'image/png', 'Lighthouse.png');
  const tilesId = await w.file(tiles(), 'image/png', 'Tiles.png');
  const panoramaId = await w.file(panorama(), 'image/png', 'Mountains.png');
  const tinyId = await w.file(tiny(), 'image/png', 'Tiny.png');
  const receiptId = await w.file(receipt(), 'image/png', 'Receipt photo.png');
  const coupeId = await w.file(readFileSync(join(root, 'fixtures', 'attachments', 'yellow-coupe.png')), 'image/png', 'Yellow coupe.png');
  const shortClip = await w.file(tune(8), 'audio/wav', 'Morning by the river.wav');
  const longClip = await w.file(tune(150, 196), 'audio/wav', 'Evening walk.wav');
  const songClip = await w.file(tune(40, 262), 'audio/wav', 'Song of the day.wav');
  const pdfId = await w.file(
    pdf('Receipt (March)', [
      { heading: 'Receipt', paragraphs: ['Hardware, timber and two kinds of screw. Paid in full.', 'Total 84.20'] },
      { heading: 'Notes', paragraphs: ['Keep for the warranty on the drill.'] },
    ]),
    'application/pdf',
    'Receipt (March).pdf',
  );
  const manualId = await w.file(
    pdf('Boiler manual', Array.from({ length: 8 }, (_, i) => ({ heading: `Section ${String(i + 1)}`, paragraphs: [LOREM_DAYS[i] ?? '', LOREM_DAYS[(i + 3) % LOREM_DAYS.length] ?? ''] }))),
    'application/pdf',
    'Boiler manual.pdf',
  );
  const webPdf = await w.file(
    pdf('How to keep a sourdough starter', [
      { heading: 'How to keep a sourdough starter', paragraphs: ['Feed it, keep it warm, and do not worry when it sulks for a day.', 'This page was saved from the web as a PDF.'] },
    ]),
    'application/pdf',
    'How to keep a sourdough starter.pdf',
    { source: { kind: 'web', address: 'https://example.org/baking/sourdough-starter' } },
  );
  const docxId = await w.file(officeFile('docx', 'Letter to the council', '# Letter to the council\n\nDear Sir or Madam,\n\nThe streetlight outside number 12 has been out since **March**.\n\nYours faithfully'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Letter to the council.docx');
  const odtId = await w.file(officeFile('odt', 'Packing list', '# Packing list\n\n- passport\n- charger\n- the good socks'), 'application/vnd.oasis.opendocument.text', 'Packing list.odt');
  const xlsxId = await w.file(
    Buffer.from(writeZip(xlsxMembers([['Item', 'Amount'], ['Rent', 950], ['Food', 310], ['Travel', 120], ['Total', '=SUM(B2:B4)']]))),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Budget.xlsx',
  );
  const csvId = await w.file(Buffer.from('date,place,amount\n2026-03-02,Market,12.40\n2026-03-05,Bakery,3.10\n'), 'text/csv', 'Spending.csv');
  const txtId = await w.file(Buffer.from('Things to remember\n\n- the spare key is with the neighbour\n- the meter is under the stairs\n'), 'text/plain', 'Things to remember.txt');
  const zipId = await w.file(Buffer.from(writeZip([{ path: 'notes.txt', bytes: Buffer.from('in a zip') }])), 'application/zip', 'Old notes.zip');
  await w.describe(pdfId, 'For the drill warranty; the shop said two years.', ['money', 'house']);
  await w.describe(webPdf, 'The method that finally worked.', ['cooking']);
  await w.describe(xlsxId, null, ['money']);
  await w.describe(manualId, 'Model 24, fitted 2019. Section 5 is the pressure.', []);
  log('media');

  const walk = await w.entry(home, {
    title: 'Walk up the hill',
    md: 'Rained the whole way. Worth it for ten minutes at the top, when the cloud lifted and the whole valley was there.\n\n![](wrenmi:' + panoramaId + ')',
    tags: ['personal', 'running'],
    created: at(2025, 9, 14, 7, 40),
    icon: 'emoji:⛰️',
    fields: { [mood]: 'happy', [outdoors]: true, [steps]: 14210, [weather]: { conditions: 'Rain, then clearing', temperatureC: 11, windKph: 22 }, [place]: { name: 'Royal Observatory', locality: 'Greenwich', country: 'United Kingdom', latitude: 51.4779, longitude: -0.0015 } },
  });
  const trip = await w.entry(lisbon, { title: 'Five days in Lisbon', md: TRIP, tags: ['travel'], created: at(2025, 4, 6, 21, 10), updated: at(2025, 4, 11, 22, 0), icon: 'emoji:🚋', fields: { [rating]: 5, [mood]: 'happy' } });
  const sections = await call('POST', `/entries/${trip}/sections`);
  const tripSection = sections.sections.find((s) => s.text.startsWith('Day 2'))?.anchor ?? sections.sections[1]?.anchor;
  await w.entry(lisbon, { title: 'Tram 28', md: 'Packed, rattling, and the best way up the hill.\n\n![](wrenmi:' + coupeId + ')', tags: ['travel'], created: at(2025, 4, 8, 10, 0) });
  log('linked entries');

  const rich = await w.entry(showcase, {
    title: 'Everything at once',
    md: RICH({ travelTitle: 'Five days in Lisbon', walk, travel, trip, tripSection, dusk: duskId, tiles: tilesId, lighthouse: lighthouseId, receipt: receiptId, shortClip, longClip, pdf: pdfId }),
    tags: ['ideas', ...Object.keys(tagColours)],
    created: at(2026, 10, 1, 8, 30),
    icon: 'lucide:sparkles',
    fields: { [mood]: 'busy', [rating]: 4, [note]: 'Every element, so that every element is designed.', [metOn]: '2026-10-01' },
  });
  await w.meta(rich, 'mainAudio', songClip);
  await w.entry(showcase, { title: 'Pictures of every shape', md: `Wide:\n\n![Mountains](wrenmi:${panoramaId})\n\nTall:\n\n![Lighthouse](wrenmi:${lighthouseId})\n\nSquare:\n\n![Tiles](wrenmi:${tilesId})\n\nTiny, smaller than a thumbnail:\n\n![Tiny](wrenmi:${tinyId})\n\nA photograph:\n\n![Yellow coupe](wrenmi:${coupeId})`, tags: ['ideas'], created: at(2026, 10, 2, 9, 0) });
  const recordings = await w.entry(showcase, { title: 'Recordings', md: `A short clip:\n\n![Morning by the river](wrenmi:audio/${shortClip})\n\nA long one:\n\n![Evening walk](wrenmi:audio/${longClip})\n\nThe song of the day is the main audio, beside the title.\n\n![Song of the day](wrenmi:audio/${songClip} "loop")`, tags: ['music'], created: at(2026, 10, 3, 19, 0), icon: 'emoji:🎧' });
  await w.meta(recordings, 'mainAudio', songClip);
  await w.entry(showcase, {
    title: 'Files of every kind',
    md: [
      'A PDF: ![Receipt (March).pdf](wrenmi:file/' + pdfId + ')',
      'A long PDF: ![Boiler manual.pdf](wrenmi:file/' + manualId + ')',
      'A web page, kept as a PDF: ![How to keep a sourdough starter.pdf](wrenmi:file/' + webPdf + ')',
      'A Word document: ![Letter to the council.docx](wrenmi:file/' + docxId + ')',
      'An OpenDocument file: ![Packing list.odt](wrenmi:file/' + odtId + ')',
      'A spreadsheet: ![Budget.xlsx](wrenmi:file/' + xlsxId + ')',
      'A CSV file: ![Spending.csv](wrenmi:file/' + csvId + ')',
      'Plain text: ![Things to remember.txt](wrenmi:file/' + txtId + ')',
      'An archive: ![Old notes.zip](wrenmi:file/' + zipId + ')',
    ].join('\n\n'),
    tags: ['money', 'house'],
    created: at(2026, 10, 4, 12, 0),
    icon: 'lucide:paperclip',
  });
  await w.entry(showcase, { title: 'Lists, to-dos and a table', md: '- [ ] call the plumber\n- [x] order the tiles\n- [ ] choose a colour\n  - [ ] ask Sam\n\n| Room | Done |\n| --- | --- |\n| Kitchen | no |\n| Hall | yes |', tags: ['house', 'projects'], created: at(2026, 10, 5, 18, 0) });
  await w.entry(showcase, { title: 'Maths', md: 'Compound growth: $A = P(1 + r/n)^{nt}$.\n\n$$\n\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}\n$$\n\nAnd the quadratic formula:\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$', tags: ['ideas'], created: at(2026, 10, 6, 20, 0) });
  await w.entry(showcase, { title: 'Embedded entries', md: `The walk, shown here in full:\n\n!<wrenmi:entry/${walk}>\n\nAnd the trip:\n\n!<wrenmi:entry/${trip}>`, tags: ['ideas'], created: at(2026, 10, 7, 9, 0) });
  log('showcase');

  await w.entry(home, { title: 'Ok', md: 'Short.', created: at(2026, 6, 2, 8, 0) });
  await w.entry(home, { title: 'An entry whose title goes on for much longer than any title reasonably should, to see where it is cut, how it wraps in the list, and what the window title and the export do with it', md: 'The body is short; the title is the point.', tags: ['ideas'], created: at(2026, 6, 3, 8, 0) });
  await w.entry(home, { title: '', md: 'An entry with no title at all.', created: at(2026, 6, 4, 8, 0) });
  await w.entry(home, { title: 'Μια μέρα στη θάλασσα', md: 'Ο ήλιος ήταν ζεστός και η θάλασσα κρύα. Γράφω στα ελληνικά για να φανεί πώς δείχνει η γραμματοσειρά.', tags: ['ελληνικά', 'travel'], created: at(2026, 7, 21, 18, 0), icon: 'emoji:🌊' });
  await w.entry(home, { title: 'Supercalifragilisticexpialidociousandthensomemorewithoutanyspaces', md: 'A title with no spaces, to see it break.', created: at(2026, 6, 5, 8, 0) });
  await w.entry(home, {
    title: 'A long entry',
    md: Array.from({ length: 40 }, (_, i) => `${i % 8 === 0 ? `## Part ${String(i / 8 + 1)}\n\n` : ''}${LOREM_DAYS[i % LOREM_DAYS.length]} ${LOREM_DAYS[(i + 5) % LOREM_DAYS.length]}`).join('\n\n'),
    tags: ['personal'],
    created: at(2026, 8, 30, 22, 0),
  });
  await w.entry(work, { title: 'Quarterly notes', md: 'Targets met, mostly. The new process is slower but nobody has lost a file since.', tags: ['work'], created: at(2026, 9, 30, 17, 0), fields: { [mood]: 'tired' } });
  await w.entry(reading, { title: 'The book about clocks', md: '> Time is what keeps everything from happening at once.\n\nFinished it on the train. Four stars, mostly for the chapter on railway time.', tags: ['reading'], created: at(2026, 9, 12, 21, 0), fields: { [rating]: 4 } });
  await w.entry(deepest, { title: 'The leak, found', md: 'Ten notebooks down, which is about how far under the sink it was.', tags: ['house'], created: at(2026, 9, 20, 8, 0) });
  await w.entry(longName, { title: 'In the notebook with the long name', md: 'One entry, to give it a count.', created: at(2026, 5, 1, 8, 0) });
  log('titles');

  const history = await w.entry(home, { title: 'Draft of a letter', md: 'Dear Ana,', tags: ['letters'], created: at(2026, 10, 10, 9, 0) });
  const drafts = ['Dear Ana,\n\nIt has been too long.', 'Dear Ana,\n\nIt has been far too long. The garden is finally doing something.', 'Dear Ana,\n\nIt has been far too long. The garden is finally doing something, and so am I.\n\nThe new job is fine.', 'Dear Ana,\n\nIt has been far too long. The garden is finally doing something, and so am I.\n\nThe new job is good, actually.', 'Dear Ana,\n\nIt has been far too long. The garden is finally doing something, and so am I.\n\nThe new job is good, actually. Come and visit in the spring?\n\nLove,\nM'];
  for (const text of drafts) {
    const { state } = markdown.markdownToState(text);
    await call('PATCH', `/entries/${history}`, { bodyState: Buffer.from(state).toString('base64'), startsSession: true });
  }
  await call('PUT', `/entries/${history}/dates`, { createdAt: at(2026, 10, 10, 9, 0), updatedAt: at(2026, 10, 24, 20, 0) });
  log('history');

  const today = Date.now();
  const todos = [
    ['Renew the passport', -9, false],
    ['Book the dentist', 0, false],
    ['Send the council letter', 2, false],
    ['Plant the bulbs', 14, false],
    ['Return the drill', -3, true],
  ];
  for (const [title, offset, done] of todos) {
    await w.entry(home, { title, md: '', tags: ['urgent'], created: ANCHOR - 20 * DAY, fields: { [roles.todo]: true, [roles.done]: done, [roles.due]: isoDay(today + offset * DAY) } });
  }
  log('to-dos');

  const tagCycle = ['personal', 'work', 'garden', 'cooking', 'friends', 'running', 'gratitude', 'weekend'];
  let made = 0;
  for (let day = at(2025, 11, 1, 8, 0); day < ANCHOR - 40 * DAY; day += 2 * DAY) {
    const d = new Date(day);
    if (d.getUTCFullYear() === 2026 && d.getUTCMonth() === 1) continue;
    const i = made++;
    await w.entry(daily, {
      title: d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
      md: LOREM_DAYS[i % LOREM_DAYS.length],
      tags: [tagCycle[i % tagCycle.length], ...(i % 5 === 0 ? [tagCycle[(i + 3) % tagCycle.length]] : [])],
      created: day + (i % 7) * 3_600_000,
      fields: i % 3 === 0 ? { [mood]: ['calm', 'busy', 'tired', 'happy'][i % 4] } : undefined,
    });
  }
  for (let h = 0; h < 12; h++) {
    await w.entry(daily, { title: `Busy day, note ${String(h + 1)}`, md: LOREM_DAYS[(h + 4) % LOREM_DAYS.length], tags: ['work'], created: at(2026, 6, 14, 7 + h, 15) });
  }
  log(`daily log (${String(made + 12)} entries)`);

  for (const [tag, colour] of Object.entries(tagColours)) await call('POST', '/entries/tags/colour', { tag, colour });
  await call('POST', '/entries/tags/icon', { tag: 'travel', icon: 'emoji:✈️' });
  await call('POST', '/entries/tags/icon', { tag: 'reading', icon: 'lucide:book' });
  await w.entry(home, { title: 'An entry with many tags', md: 'Tagged with everything, to see the bar overflow.', tags: [...extraTags, ...Object.keys(tagColours)], created: at(2026, 9, 1, 8, 0) });
  log('tags');

  const today_ = (await call('POST', '/pins/groups', { name: 'Today' })).groupId;
  const reference = (await call('POST', '/pins/groups', { name: 'Reference' })).groupId;
  await call('PUT', `/pins/${rich}`, { groupId: null });
  await call('PUT', `/pins/${history}`, { groupId: today_ });
  await call('PUT', `/pins/${walk}`, { groupId: today_ });
  await call('PUT', `/pins/${trip}`, { groupId: reference });
  await call('PUT', `/pins/${lisbon}`, { groupId: reference });
  log('pins');

  const source = { app: 'dayone', source: join(root, 'fixtures', 'markdown', 'dayone', 'selected-entries-with-media.zip') };
  const preview = await call('POST', '/vault/import/preview', source);
  await call('POST', '/vault/import', {
    reviewId: preview.reviewId,
    entries: preview.entries.map((e) => e.id),
    notebooks: preview.notebooks.map((n) => n.id),
    attachments: preview.attachments.map((a) => a.id),
    replace: [],
    copy: [],
  });
  await call('DELETE', '/vault/import/runs');
  log('import');

  const drafts_ = await w.notebook('Old drafts', null, 'emoji:🗑️');
  for (let i = 0; i < 4; i++) await w.entry(drafts_, { title: `Abandoned draft ${String(i + 1)}`, md: LOREM_DAYS[i], created: at(2025, 12, 2 + i, 8, 0) });
  for (let i = 0; i < 8; i++) {
    const gone = await w.entry(home, { title: `Deleted note ${String(i + 1)}`, md: LOREM_DAYS[(i + 6) % LOREM_DAYS.length], tags: i % 2 === 0 ? ['ideas'] : [], created: at(2026, 3, 1 + i, 8, 0) });
    await call('DELETE', `/entries/${gone}`);
  }
  await call('DELETE', `/notebooks/${drafts_}`);
  log('trash');
}

async function fillNearlyEmpty(api) {
  const w = writer(api);
  const home = (await api.call('GET', '/notebooks')).notebooks[0].docId;
  await w.entry(home, { title: 'First entry', md: 'Trying this out.', created: ANCHOR - 2 * DAY });
}

async function emptyOut(api) {
  const listed = await api.call('GET', '/entries');
  for (const entry of listed.entries) await api.call('DELETE', `/entries/${entry.docId}?permanent=true`);
}

export async function makeCatalogueJournal(out, { log = () => {} } = {}) {
  mkdirSync(dirname(out), { recursive: true });
  const argon2id = await loadArgon2id();
  const enc = (s) => new TextEncoder().encode(s);
  await createContainerWithVaults({
    path: out,
    vaults: [{ password: enc(CATALOGUE_PASSWORDS.catalogue) }, { password: enc(CATALOGUE_PASSWORDS.nearlyEmpty) }, { password: enc(CATALOGUE_PASSWORDS.empty) }],
    containerBytes: 256 * 1024 * 1024,
    seedNowMs: ANCHOR - 30 * DAY,
    argon2id,
  });
  log('container');

  const sessions = new VaultSessionManager(argon2id);
  const socketPath = socketPathFor(`wj-catalogue-${String(process.pid)}`);
  const server = await startApiServer(buildRoutes(sessions), { socketPath });
  const api = client(socketPath);
  try {
    await api.unlock(out, CATALOGUE_PASSWORDS.catalogue);
    await fillCatalogue(api, log);
    await api.lock();
    await api.unlock(out, CATALOGUE_PASSWORDS.nearlyEmpty);
    await fillNearlyEmpty(api);
    await api.lock();
    await api.unlock(out, CATALOGUE_PASSWORDS.empty);
    await emptyOut(api);
    await api.lock();
  } finally {
    await server.close();
    await sessions.lock();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at_ = argv.indexOf('--out');
  const out = at_ >= 0 ? argv[at_ + 1] : join(root, 'fixtures', 'scratch', 'catalogue');
  if (existsSync(out) && !argv.includes('--force')) {
    console.error(`${relative(root, out)} already exists; --force makes it again`);
    process.exit(1);
  }
  rmSync(out, { force: true });
  const started = Date.now();
  await makeCatalogueJournal(out, { log: (what) => console.log(`  ${what} (${String(Math.round((Date.now() - started) / 1000))} s)`) });
  console.log(`wrote ${relative(root, out)}`);
  for (const [name, password] of Object.entries(CATALOGUE_PASSWORDS)) console.log(`  ${name}: ${password}`);
}
