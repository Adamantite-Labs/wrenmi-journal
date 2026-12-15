// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { ENTRY_META_FIELD, MAIN_AUDIO_KEY } from '@wrenmi/api-contract';

import { App } from './App.js';
import { clock } from './audio-playback.js';
import { isAudioFile } from './AttachmentAudio.js';
import { chooseMainAudio, clipsIn, mainAudioOf, removeMainAudio } from './entry-audio.js';
import { thumbnailOf } from './entry-thumbnail.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

const paused = new WeakMap<HTMLMediaElement, boolean>();
const made: HTMLAudioElement[] = [];
beforeAll(() => {
  const create = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (tag === 'audio') made.push(element as HTMLAudioElement);
    return element;
  }) as typeof document.createElement;
  URL.createObjectURL ??= () => 'blob:audio';
  URL.revokeObjectURL ??= () => undefined;
  const proto = HTMLMediaElement.prototype;
  Object.defineProperty(proto, 'paused', { configurable: true, get(this: HTMLMediaElement) { return paused.get(this) ?? true; } });
  proto.play = function (this: HTMLMediaElement) {
    paused.set(this, false);
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  };
  proto.pause = function (this: HTMLMediaElement) {
    if (paused.get(this) === false) {
      paused.set(this, true);
      this.dispatchEvent(new Event('pause'));
    }
  };
  proto.load = () => undefined;
  proto.canPlayType = (type: string) => (type.startsWith('audio/') ? 'maybe' : '');
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function docWith(
  text: string,
  clips: readonly { blobId: string; name: string; loop?: boolean }[],
  pictures: readonly string[] = [],
): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  const nodes = [
    ...clips.map(({ blobId, name, loop }) => {
      const clip = new Y.XmlElement('attachmentAudio');
      clip.setAttribute('blobId', blobId);
      clip.setAttribute('name', name);
      if (loop === true) clip.setAttribute('loop', true as unknown as string);
      const line = new Y.XmlElement('paragraph');
      line.insert(0, [clip]);
      return line;
    }),
    ...pictures.map((blobId) => {
      const image = new Y.XmlElement('attachmentImage');
      image.setAttribute('blobId', blobId);
      return image;
    }),
  ];
  doc.getXmlFragment('body').insert(0, [paragraph, ...nodes]);
  return doc;
}

const stateOf = (doc: Y.Doc): string => toBase64(Y.encodeStateAsUpdate(doc));

async function storeAudio(backend: FakeBackend): Promise<string> {
  const reply = await backend.request('POST', '/attachments', { mediaType: 'audio/mpeg', data: 'AAAA' });
  return (reply.body as { blobId: string }).blobId;
}

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

async function openEntry(backend: FakeBackend, title: string) {
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await within(tree()).findByText(title));
  return user;
}

describe('the main audio, in the document', () => {
  it('is none until one is chosen, however many clips there are', () => {
    const doc = docWith('Two songs.', [
      { blobId: 'a'.repeat(32), name: 'First' },
      { blobId: 'b'.repeat(32), name: 'Second' },
    ]);
    expect(clipsIn(doc).map((c) => c.name)).toEqual(['First', 'Second']);
    expect(mainAudioOf(doc)).toBeNull();

    chooseMainAudio(doc, 'b'.repeat(32));
    expect(mainAudioOf(doc)).toEqual({ blobId: 'b'.repeat(32), name: 'Second', loop: false });
    removeMainAudio(doc);
    expect(mainAudioOf(doc)).toBeNull();
  });

  it('is none once its clip has left the body', () => {
    const doc = docWith('A song.', [{ blobId: 'a'.repeat(32), name: 'Song' }]);
    chooseMainAudio(doc, 'a'.repeat(32));
    const body = doc.getXmlFragment('body');
    body.delete(1, 1);
    expect(mainAudioOf(doc)).toBeNull();
  });

  it('a clip is never the thumbnail, even when it is the only attachment', () => {
    expect(thumbnailOf(docWith('Only a song.', [{ blobId: 'a'.repeat(32), name: 'Song' }]))).toBeNull();
    expect(thumbnailOf(docWith('A song and a picture.', [{ blobId: 'a'.repeat(32), name: 'Song' }], ['c'.repeat(32)]))).toBe(
      'c'.repeat(32),
    );
  });

  it('knows an audio file by its type, or by its extension when the system names none', () => {
    expect(isAudioFile(new File([], 'song.mp3', { type: 'audio/mpeg' }))).toBe(true);
    expect(isAudioFile(new File([], 'Voice note.opus', { type: '' }))).toBe(true);
    expect(isAudioFile(new File([], 'notes.txt', { type: '' }))).toBe(false);
    expect(isAudioFile(new File([], 'photo.png', { type: 'image/png' }))).toBe(false);
  });

  it('says a time as a player does', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(42.9)).toBe('0:42');
    expect(clock(195)).toBe('3:15');
    expect(clock(3727)).toBe('1:02:07');
  });
});

describe('clips in the entry, and the button beside the title', () => {
  it('draws a player for each clip, and no button by the title until one is made main', async () => {
    const backend = fakeBackend();
    const one = await storeAudio(backend);
    const two = await storeAudio(backend);
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Saturday',
      bodyState: stateOf(docWith('Two recordings.', [{ blobId: one, name: 'Birds' }, { blobId: two, name: 'Rain' }])),
    });
    const user = await openEntry(backend, 'Saturday');

    expect(await screen.findByRole('group', { name: 'Audio: Birds' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Audio: Rain' })).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Play Birds' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('button', { name: /main audio/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'More for Rain' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Make main audio' }));

    const title = await screen.findByRole('button', { name: 'Play main audio, Rain' });
    expect(within(screen.getByRole('group', { name: 'Audio: Rain' })).getByText('Main audio')).toBeTruthy();
    const row = title.closest('.main-audio-row');
    expect(row).not.toBeNull();
    expect(row!.parentElement!.classList.contains('entry-title-row')).toBe(true);
    expect(row!.previousElementSibling).toBe(screen.getByRole('textbox', { name: 'Title' }));

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const row = backend.row('a'.repeat(32));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Uint8Array.from(atob(row?.bodyState ?? ''), (c) => c.charCodeAt(0)));
      expect(doc.getMap(ENTRY_META_FIELD).get(MAIN_AUDIO_KEY)).toBe(two);
    });

    await user.click(screen.getByRole('button', { name: 'More for Rain' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove as main audio' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /main audio/ })).toBeNull());
    expect(screen.getByRole('group', { name: 'Audio: Rain' })).toBeTruthy();
  });

  it('plays one at a time, and the title button and the clip are the same player', async () => {
    const backend = fakeBackend();
    const one = await storeAudio(backend);
    const two = await storeAudio(backend);
    const doc = docWith('Two recordings.', [{ blobId: one, name: 'Birds' }, { blobId: two, name: 'Rain' }]);
    chooseMainAudio(doc, two);
    backend.seed({ docId: 'a'.repeat(32), title: 'Saturday', bodyState: stateOf(doc) });
    const user = await openEntry(backend, 'Saturday');

    const birds = await screen.findByRole('button', { name: 'Play Birds' });
    await waitFor(() => expect((birds as HTMLButtonElement).disabled).toBe(false));
    await user.click(birds);
    expect(await screen.findByRole('button', { name: 'Pause Birds' })).toBeTruthy();

    const main = await screen.findByRole('button', { name: 'Play main audio, Rain' });
    await waitFor(() => expect((main as HTMLButtonElement).disabled).toBe(false));
    await user.click(main);
    expect(await screen.findByRole('button', { name: 'Pause Rain' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play Birds' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause main audio, Rain' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Pause Rain' }));
    expect(await screen.findByRole('button', { name: 'Play main audio, Rain' })).toBeTruthy();
  });

  it('is taken off from the bar over the head, not offered in Reading mode, and the clip stays', async () => {
    const backend = fakeBackend();
    await twoClips(backend);
    const user = await openEntry(backend, 'Saturday');

    const bar = await screen.findByRole('group', { name: 'Main audio: Rain' });
    expect(within(screen.getByRole('group', { name: 'Audio: Rain' })).getByText('Main audio')).toBeTruthy();
    expect(within(bar).queryByRole('slider')).toBeNull();

    await user.click(within(screen.getByRole('group', { name: 'Editing' })).getByRole('button', { name: 'Reading' }));
    expect(within(await screen.findByRole('group', { name: 'Main audio: Rain' })).queryByRole('button', { name: /^Remove as main audio/ })).toBeNull();
    await user.click(within(screen.getByRole('group', { name: 'Editing' })).getByRole('button', { name: 'Edit' }));

    await user.click(within(await screen.findByRole('group', { name: 'Main audio: Rain' })).getByRole('button', { name: /^Remove as main audio/ }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Main audio: Rain' })).toBeNull());
    expect(within(screen.getByRole('group', { name: 'Audio: Rain' })).queryByText('Main audio')).toBeNull();
  });

  it('removing the clip takes the main audio with it', async () => {
    const backend = fakeBackend();
    const one = await storeAudio(backend);
    const doc = docWith('A recording.', [{ blobId: one, name: 'Birds' }]);
    chooseMainAudio(doc, one);
    backend.seed({ docId: 'a'.repeat(32), title: 'Saturday', bodyState: stateOf(doc) });
    const user = await openEntry(backend, 'Saturday');

    await screen.findByRole('button', { name: 'Play main audio, Birds' });
    fireEvent.contextMenu(screen.getByRole('group', { name: 'Audio: Birds' }), { clientX: 10, clientY: 10 });
    await user.click(await screen.findByRole('menuitem', { name: 'Remove from entry' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Audio: Birds' })).toBeNull());
    expect(screen.queryByRole('button', { name: /main audio/ })).toBeNull();
  });

  it('adds a file from the toolbar as a clip under its name, asking about its details when set to ask', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Saturday', bodyState: stateOf(docWith('Words.', [])) });
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'ask' });
    const user = await openEntry(backend, 'Saturday');
    await screen.findByRole('textbox', { name: 'Entry text' });

    const file = new File([new Uint8Array([1, 2, 3])], 'Morning walk.m4a', { type: 'audio/mp4' });
    await user.upload(screen.getByLabelText('Add audio'), file);

    const dialog = await screen.findByRole('dialog', { name: 'Adding audio' });
    await user.click(within(dialog).getByRole('radio', { name: /Remove metadata/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add audio' }));

    expect(await screen.findByRole('group', { name: 'Audio: Morning walk' })).toBeTruthy();
    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ mediaType: 'audio/mp4', metadataPolicy: 'remove' });
    expect(within(dialog).queryByText('Size')).toBeNull();
  });

  it('declining the question stores nothing', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Saturday', bodyState: stateOf(docWith('Words.', [])) });
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'ask' });
    const user = await openEntry(backend, 'Saturday');
    await screen.findByRole('textbox', { name: 'Entry text' });
    const before = backend.countOf('POST', '/attachments');

    await user.upload(screen.getByLabelText('Add audio'), new File([new Uint8Array([1])], 'x.mp3', { type: 'audio/mpeg' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adding audio' });
    await user.click(within(dialog).getByRole('button', { name: "Don't add this audio" }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Adding audio' })).toBeNull());
    expect(backend.countOf('POST', '/attachments')).toBe(before);
    expect(screen.queryByRole('group', { name: /^Audio:/ })).toBeNull();
  });
});

async function twoClips(backend: FakeBackend, options: { main?: boolean; loop?: boolean } = {}) {
  const one = await storeAudio(backend);
  const two = await storeAudio(backend);
  const doc = docWith('Two recordings.', [
    { blobId: one, name: 'Birds' },
    { blobId: two, name: 'Rain', loop: options.loop ?? false },
  ]);
  if (options.main !== false) chooseMainAudio(doc, two);
  backend.seed({ docId: 'a'.repeat(32), title: 'Saturday', bodyState: stateOf(doc) });
  return { one, two };
}

const docOf = (backend: FakeBackend): Y.Doc => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(backend.row('a'.repeat(32))?.bodyState ?? ''), (c) => c.charCodeAt(0)));
  return doc;
};

describe('on repeat', () => {
  it('is set from the clip, saved on it, and the player and the title button follow it', async () => {
    const backend = fakeBackend();
    await twoClips(backend);
    const user = await openEntry(backend, 'Saturday');

    const repeat = await screen.findByRole('button', { name: 'Repeat Rain' });
    expect(repeat.getAttribute('aria-pressed')).toBe('false');
    await user.click(repeat);
    expect(screen.getByRole('button', { name: 'Repeat Rain' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(made.filter((a) => a.loop)).toHaveLength(1));

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(clipsIn(docOf(backend)).find((c) => c.name === 'Rain')?.loop).toBe(true));
    expect(clipsIn(docOf(backend)).find((c) => c.name === 'Birds')?.loop).toBe(false);
    expect(mainAudioOf(docOf(backend))?.loop).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Repeat Rain' }));
    await waitFor(() => expect(made.filter((a) => a.loop)).toHaveLength(0));
  });

  it('opens on repeat when it was saved so', async () => {
    const backend = fakeBackend();
    await twoClips(backend, { loop: true });
    await openEntry(backend, 'Saturday');
    expect((await screen.findByRole('button', { name: 'Repeat Rain' })).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Repeat Birds' }).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('playing the main audio when an entry opens', () => {
  const mainButton = () => screen.findByRole('button', { name: /main audio, Rain$/ });

  it('plays nothing by itself unless the setting is on', async () => {
    const backend = fakeBackend();
    await twoClips(backend);
    await openEntry(backend, 'Saturday');
    const main = await mainButton();
    await waitFor(() => expect((main as HTMLButtonElement).disabled).toBe(false));
    expect(main.getAttribute('aria-label')).toBe('Play main audio, Rain');
    expect(made.some((a) => !a.paused)).toBe(false);
  });

  it('starts it when the person opens the entry, once, and a pause holds', async () => {
    const backend = fakeBackend({ writing: { autoplayMainAudio: true } });
    await twoClips(backend);
    const user = await openEntry(backend, 'Saturday');
    expect(await screen.findByRole('button', { name: 'Pause main audio, Rain' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play Birds' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Pause main audio, Rain' }));
    expect(await screen.findByRole('button', { name: 'Play main audio, Rain' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'As written' }));
    await user.click(await screen.findByRole('button', { name: 'Formatted' }));
    await screen.findByRole('group', { name: 'Audio: Rain' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: 'Play main audio, Rain' })).toBeTruthy();
  });

  it('does not start a main audio chosen while the entry is open', async () => {
    const backend = fakeBackend({ writing: { autoplayMainAudio: true } });
    await twoClips(backend, { main: false });
    const user = await openEntry(backend, 'Saturday');
    await user.click(await screen.findByRole('button', { name: 'More for Rain' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Make main audio' }));
    const main = await screen.findByRole('button', { name: /main audio, Rain$/ });
    await waitFor(() => expect((main as HTMLButtonElement).disabled).toBe(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(main.getAttribute('aria-label')).toBe('Play main audio, Rain');
  });

  it('is a switch on Entry list, off until it is turned on', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const toggle = await screen.findByRole('switch', { name: /Play main audio when an entry opens/ });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ writing: { autoplayMainAudio: true } }));
  });
});

describe('under the privacy cover', () => {
  it('pauses what plays when the cover goes up, and carries on when the window is back', async () => {
    const backend = fakeBackend({ guidance: { coverOnBlur: true } });
    await twoClips(backend);
    const user = await openEntry(backend, 'Saturday');
    const play = await screen.findByRole('button', { name: 'Play Birds' });
    await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
    await user.click(play);
    await screen.findByRole('button', { name: 'Pause Birds' });

    fireEvent.blur(window);
    expect(await screen.findByRole('button', { name: 'Play Birds' })).toBeTruthy();
    fireEvent.focus(window);
    expect(await screen.findByRole('button', { name: 'Pause Birds' })).toBeTruthy();
  });

  it('leaves it playing when the cover is off, as it is until turned on', async () => {
    const backend = fakeBackend();
    await twoClips(backend);
    const user = await openEntry(backend, 'Saturday');
    const play = await screen.findByRole('button', { name: 'Play Birds' });
    await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
    await user.click(play);
    await screen.findByRole('button', { name: 'Pause Birds' });
    fireEvent.blur(window);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: 'Pause Birds' })).toBeTruthy();
    fireEvent.focus(window);
  });
});

describe('making a recording smaller', () => {
  async function entryWithClip(mediaType: string) {
    const backend = fakeBackend();
    const reply = await backend.request('POST', '/attachments', { mediaType, data: 'AAAA' });
    const blobId = (reply.body as { blobId: string }).blobId;
    backend.seed({ docId: '7'.repeat(32), title: 'Voice notes', bodyState: stateOf(docWith('A memo.', [{ blobId, name: 'Memo' }])) });
    const user = await openEntry(backend, 'Voice notes');
    await user.click(await screen.findByRole('button', { name: 'More for Memo' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    return { backend, user };
  }

  it('offers Speech and Music on a WAV, an MP3, an M4A or a FLAC, saying what it costs', async () => {
    const { user } = await entryWithClip('audio/wav');
    await user.click(await screen.findByRole('menuitem', { name: 'Reduce file size…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reduce file size' });
    expect(within(dialog).getByRole('button', { name: 'Speech · mono, 32 kbps' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Music · stereo, 128 kbps' })).toBeTruthy();
    expect(screen.getByText(/Permanently converts this recording/)).toBeTruthy();
  });

  it('does not offer it on a recording already in Opus, which would only lose more', async () => {
    await entryWithClip('audio/ogg');
    await screen.findByRole('menuitem', { name: 'Name and description…' });
    expect(screen.queryByRole('menuitem', { name: 'Reduce file size…' })).toBeNull();
  });

  it('says it could not, and replaces nothing, where there is no encoder to do it with', async () => {
    const { backend, user } = await entryWithClip('audio/flac');
    await user.click(await screen.findByRole('menuitem', { name: 'Reduce file size…' }));
    await user.click(await screen.findByRole('button', { name: /Speech/ }));
    expect(await screen.findByText('Could not read this recording')).toBeTruthy();
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });
});

describe('a clip, a file and a picture read their file once, not in a loop', () => {
  it('reads each one a handful of times at most while the entry stays open, menu and all', async () => {
    const backend = fakeBackend();
    const store = async (mediaType: string) =>
      ((await backend.request('POST', '/attachments', { mediaType, data: 'AAAA' })).body as { blobId: string }).blobId;
    const clip = await store('audio/mpeg');
    const picture = await store('image/png');
    const doc = docWith('Everything at once.', [{ blobId: clip, name: 'Memo' }], [picture]);
    const file = new Y.XmlElement('attachmentFile');
    file.setAttribute('blobId', await store('application/pdf'));
    file.setAttribute('name', 'Receipt.pdf');
    doc.getXmlFragment('body').insert(doc.getXmlFragment('body').length, [file]);
    backend.seed({ docId: '7'.repeat(32), title: 'Voice notes', bodyState: stateOf(doc) });

    const user = await openEntry(backend, 'Voice notes');
    await user.click(await screen.findByRole('button', { name: 'More for Memo' }));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(backend.countOf('GET', '/about')).toBeLessThanOrEqual(6);
    expect(backend.countOf('GET', '/attachments/')).toBeLessThanOrEqual(12);
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeTruthy();
  });
});
