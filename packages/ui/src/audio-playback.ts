import { useEffect, useState } from 'react';

import type { AttachmentResponse } from '@wrenmi/api-contract';

import { ApiCallError, call, type Transport } from './transport.js';

const HELD_MS = 5_000;

export type ClipState = 'loading' | 'ready' | 'missing' | 'unplayable';

interface Track {
  readonly audio: HTMLAudioElement;
  url: string | null;
  state: ClipState;
  users: number;
  release?: ReturnType<typeof setTimeout> | undefined;
  readonly listeners: Set<() => void>;
  peaks: readonly number[] | null;
}

export const PEAK_BARS = 64;
const PEAK_MAX_SECONDS = 20 * 60;

async function measurePeaks(bytes: Uint8Array): Promise<readonly number[] | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  try {
    const decoded = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(bytes.slice().buffer);
    const samples = decoded.getChannelData(0);
    const per = Math.max(1, Math.floor(samples.length / PEAK_BARS));
    const bars: number[] = [];
    for (let bar = 0; bar < PEAK_BARS; bar += 1) {
      let top = 0;
      const end = Math.min(samples.length, (bar + 1) * per);
      for (let at = bar * per; at < end; at += 1) top = Math.max(top, Math.abs(samples[at]!));
      bars.push(top);
    }
    const loudest = Math.max(...bars);
    return loudest > 0 ? bars.map((bar) => bar / loudest) : null;
  } catch {
    return null;
  }
}

const tracks = new Map<string, Track>();
let playing: HTMLAudioElement | null = null;

function notify(track: Track): void {
  for (const listener of track.listeners) listener();
}

function trackFor(transport: Transport, blobId: string): Track {
  const existing = tracks.get(blobId);
  if (existing !== undefined) return existing;

  const audio = document.createElement('audio');
  audio.preload = 'metadata';
  const track: Track = { audio, url: null, state: 'loading', users: 0, listeners: new Set(), peaks: null };
  tracks.set(blobId, track);

  for (const event of ['play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata', 'ended', 'seeked']) {
    audio.addEventListener(event, () => notify(track));
  }
  audio.addEventListener('play', () => {
    if (playing !== null && playing !== audio) playing.pause();
    playing = audio;
  });
  audio.addEventListener('pause', () => {
    if (playing === audio) playing = null;
  });
  audio.addEventListener('ended', () => {
    audio.currentTime = 0;
  });
  audio.addEventListener('error', () => {
    if (track.url === null) return;
    track.state = 'unplayable';
    notify(track);
  });

  void call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`)
    .then((got) => {
      if (tracks.get(blobId) !== track) return;
      const bytes = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
      track.url = URL.createObjectURL(new Blob([bytes], { type: got.mediaType }));
      audio.src = track.url;
      track.state = audio.canPlayType(got.mediaType) === '' ? 'unplayable' : 'ready';
      notify(track);
      if (track.state !== 'ready') return;
      audio.addEventListener(
        'loadedmetadata',
        () => {
          if (!(audio.duration <= PEAK_MAX_SECONDS)) return;
          void measurePeaks(bytes).then((peaks) => {
            if (tracks.get(blobId) !== track || peaks === null) return;
            track.peaks = peaks;
            notify(track);
          });
        },
        { once: true },
      );
    })
    .catch((error: unknown) => {
      if (tracks.get(blobId) !== track) return;
      if (error instanceof ApiCallError && error.status === 404) track.state = 'missing';
      notify(track);
    });

  return track;
}

function drop(blobId: string): void {
  const track = tracks.get(blobId);
  if (track === undefined) return;
  if (track.release !== undefined) clearTimeout(track.release);
  if (!track.audio.paused) track.audio.pause();
  if (track.audio.hasAttribute('src')) {
    track.audio.removeAttribute('src');
    track.audio.load();
  }
  if (track.url !== null) URL.revokeObjectURL(track.url);
  tracks.delete(blobId);
}

function hold(transport: Transport, blobId: string): Track {
  const track = trackFor(transport, blobId);
  if (track.release !== undefined) clearTimeout(track.release);
  track.release = undefined;
  track.users += 1;
  return track;
}

function letGo(blobId: string): void {
  const track = tracks.get(blobId);
  if (track === undefined) return;
  track.users = Math.max(0, track.users - 1);
  if (track.users > 0 || track.release !== undefined) return;
  track.release = setTimeout(() => {
    const still = tracks.get(blobId);
    if (still !== undefined && still.users === 0) drop(blobId);
  }, HELD_MS);
}

let pausedByCover: HTMLAudioElement | null = null;

export function pauseForCover(): void {
  if (playing === null) return;
  pausedByCover = playing;
  playing.pause();
}

export function resumeAfterCover(): void {
  const was = pausedByCover;
  pausedByCover = null;
  if (was === null || !was.paused) return;
  if (![...tracks.values()].some((track) => track.audio === was)) return;
  void was.play().catch(() => undefined);
}

export function stopAllAudio(): void {
  for (const blobId of [...tracks.keys()]) drop(blobId);
  playing = null;
  pausedByCover = null;
}

export interface ClipControls {
  readonly state: ClipState;
  readonly playing: boolean;
  readonly time: number;
  readonly duration: number | null;
  readonly peaks: readonly number[] | null;
  readonly toggle: () => void;
  readonly restart: () => void;
  readonly seek: (seconds: number) => void;
}

export function useClip(transport: Transport, blobId: string, loop = false): ClipControls {
  const [track, setTrack] = useState<Track | null>(null);
  const [, rerender] = useState(0);

  useEffect(() => {
    const held = hold(transport, blobId);
    const listener = (): void => rerender((n) => n + 1);
    held.listeners.add(listener);
    setTrack(held);
    return () => {
      held.listeners.delete(listener);
      letGo(blobId);
    };
  }, [transport, blobId]);

  const audio = track?.audio ?? null;
  useEffect(() => {
    if (audio !== null) audio.loop = loop;
  }, [audio, loop]);
  const duration = audio !== null && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
  return {
    state: track?.state ?? 'loading',
    playing: audio !== null && !audio.paused,
    time: audio?.currentTime ?? 0,
    duration,
    peaks: track?.peaks ?? null,
    toggle: () => {
      if (audio === null || track?.state !== 'ready') return;
      if (audio.paused) {
        audio.play().catch(() => {
          track.state = 'unplayable';
          notify(track);
        });
      } else audio.pause();
    },
    restart: () => {
      if (audio !== null) audio.currentTime = 0;
    },
    seek: (seconds: number) => {
      if (audio === null || !Number.isFinite(seconds)) return;
      audio.currentTime = Math.max(0, duration === null ? seconds : Math.min(duration, seconds));
    },
  };
}

export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');
  return h > 0 ? `${String(h)}:${String(m).padStart(2, '0')}:${s}` : `${String(m)}:${s}`;
}
