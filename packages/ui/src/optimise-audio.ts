import type { AttachmentResponse, ReplaceAttachmentResponse } from '@wrenmi/api-contract';

import { worthSaving } from './attachment-offers.js';
import { base64Of, bytesOf } from './base64.js';
import { oggOpus, type OpusPacket } from './ogg-opus.js';
import { call, type Transport } from './transport.js';

export const AUDIO_PRESETS = {
  speech: { label: 'Speech', keeps: 'mono, 32 kbps', channels: 1, bitrate: 32_000 },
  music: { label: 'Music', keeps: 'stereo, 128 kbps', channels: 2, bitrate: 128_000 },
} as const;
export type AudioPreset = keyof typeof AUDIO_PRESETS;
export const AUDIO_PRESET_ORDER: readonly AudioPreset[] = ['speech', 'music'];

export const AUDIO_MAX_SECONDS = 10 * 60;

const SHRINKABLE = new Set(['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/flac']);

export function canReduceAudio(mediaType: string): boolean {
  return SHRINKABLE.has(mediaType.toLowerCase());
}

export type ReduceAudioResult =
  | {
      readonly outcome: 'optimised';
      readonly was: string;
      readonly now: string;
      readonly beforeBytes: number;
      readonly afterBytes: number;
      readonly entriesChanged: number;
    }
  | { readonly outcome: 'not-optimised'; readonly why: 'not-smaller' | 'unreadable-format' | 'too-long' }
  | { readonly outcome: 'failed' };

const PRE_SKIP = 312;
const RATE = 48_000;
const FRAME = 960;

function durationOf(bytes: Uint8Array, mediaType: string): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType }));
    const element = document.createElement('audio');
    const done = (value: number | null): void => {
      URL.revokeObjectURL(url);
      element.removeAttribute('src');
      resolve(value);
    };
    element.preload = 'metadata';
    element.addEventListener('loadedmetadata', () => done(Number.isFinite(element.duration) ? element.duration : null), { once: true });
    element.addEventListener('error', () => done(null), { once: true });
    element.src = url;
  });
}

export async function encodeOpus(
  bytes: Uint8Array,
  mediaType: string,
  preset: AudioPreset,
): Promise<Uint8Array | 'unreadable-format' | 'too-long'> {
  if (typeof AudioEncoder !== 'function' || typeof OfflineAudioContext !== 'function') return 'unreadable-format';
  const seconds = await durationOf(bytes, mediaType);
  if (seconds === null) return 'unreadable-format';
  if (seconds > AUDIO_MAX_SECONDS) return 'too-long';

  let buffer: AudioBuffer;
  try {
    buffer = await new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate: RATE }).decodeAudioData(
      bytes.slice().buffer,
    );
  } catch {
    return 'unreadable-format';
  }

  const channels = Math.min(AUDIO_PRESETS[preset].channels, buffer.numberOfChannels);
  const sources = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const planes: Float32Array[] =
    channels === 1 && sources.length > 1
      ? [sources[0]!.map((_, i) => sources.reduce((sum, plane) => sum + plane[i]!, 0) / sources.length)]
      : sources.slice(0, channels);

  const packets: OpusPacket[] = [];
  let failure: unknown = null;
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, samples: Math.round(((chunk.duration ?? 20_000) * RATE) / 1_000_000) });
    },
    error: (error) => {
      failure = error;
    },
  });
  try {
    encoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: channels, bitrate: AUDIO_PRESETS[preset].bitrate });
    const total = buffer.length;
    for (let at = 0; at < total; at += FRAME) {
      const frames = Math.min(FRAME, total - at);
      const data = new Float32Array(frames * channels);
      planes.forEach((plane, c) => data.set(plane.subarray(at, at + frames), c * frames));
      const audio = new AudioData({
        format: 'f32-planar',
        sampleRate: RATE,
        numberOfFrames: frames,
        numberOfChannels: channels,
        timestamp: Math.round((at * 1_000_000) / RATE),
        data,
      });
      encoder.encode(audio);
      audio.close();
    }
    await encoder.flush();
  } catch {
    return 'unreadable-format';
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (failure !== null || packets.length === 0) return 'unreadable-format';

  const serial = crypto.getRandomValues(new Uint32Array(1))[0]!;
  return oggOpus(packets, { channels, preSkip: PRE_SKIP, totalSamples: buffer.length, serial });
}

export async function reduceAudio(transport: Transport, blobId: string, preset: AudioPreset): Promise<ReduceAudioResult> {
  let held: AttachmentResponse;
  try {
    held = await call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`);
  } catch {
    return { outcome: 'failed' };
  }
  if (!canReduceAudio(held.mediaType)) return { outcome: 'not-optimised', why: 'not-smaller' };
  const before = bytesOf(held.data);
  const encoded = await encodeOpus(before, held.mediaType, preset);
  if (typeof encoded === 'string') return { outcome: 'not-optimised', why: encoded };
  if (!worthSaving(before.byteLength, encoded.byteLength)) return { outcome: 'not-optimised', why: 'not-smaller' };
  try {
    const replaced = await call<ReplaceAttachmentResponse>(transport, 'POST', '/attachments/replace', {
      blobId,
      data: base64Of(encoded),
      mediaType: 'audio/ogg',
      storedAs: 'custom',
    });
    return {
      outcome: 'optimised',
      was: replaced.was,
      now: replaced.now,
      beforeBytes: replaced.beforeBytes,
      afterBytes: replaced.afterBytes,
      entriesChanged: replaced.entriesChanged,
    };
  } catch {
    return { outcome: 'failed' };
  }
}
