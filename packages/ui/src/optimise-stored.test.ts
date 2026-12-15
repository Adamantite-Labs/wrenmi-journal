import { afterEach, describe, expect, it, vi } from 'vitest';

import { QUALITY_PRESETS } from '@wrenmi/api-contract';

import type { Optimised } from './optimise.js';

const encode = vi.hoisted(() => vi.fn());
vi.mock('./optimise.js', () => ({ optimiseImage: encode }));

const { measureSavings } = await import('./optimise-stored.js');

function holding(bytes: number, storedAs = 'as-supplied') {
  return {
    request: vi.fn(() =>
      Promise.resolve({
        status: 200,
        body: { blobId: 'a'.repeat(32), mediaType: 'image/webp', byteLength: bytes, data: btoa('x'.repeat(bytes)), storedAs },
      }),
    ),
  };
}

const made = (bytes: number): Optimised => ({
  bytes: new Uint8Array(bytes) as Uint8Array<ArrayBuffer>,
  mediaType: 'image/webp',
  width: 1,
  height: 1,
});

function answering(byPreset: Record<'high' | 'balanced' | 'maximum', Optimised | string>) {
  encode.mockImplementation((_file: Blob, settings: { quality: number }) => {
    const preset = (['high', 'balanced', 'maximum'] as const).find(
      (one) => QUALITY_PRESETS[one].quality === settings.quality,
    )!;
    return Promise.resolve(byPreset[preset]);
  });
}

afterEach(() => encode.mockReset());

describe('measuring a stored photo', () => {
  it('keeps measuring when one preset is no smaller, as on a photo already re-encoded at upload', async () => {
    answering({ high: 'not-smaller', balanced: made(90_000), maximum: made(60_000) });

    const measured = await measureSavings(holding(100_000) as never, 'a'.repeat(32));

    expect(measured.savings.map((saving) => saving.preset)).toEqual(['balanced', 'maximum']);
    expect(measured.noSaving).toEqual(['high']);
    expect(measured.why).toBeUndefined();
    expect(encode).toHaveBeenCalledTimes(3);
  });

  it('says it is already as small as it gets only when no preset is smaller', async () => {
    answering({ high: 'not-smaller', balanced: 'not-smaller', maximum: made(120_000) });

    const measured = await measureSavings(holding(100_000) as never, 'a'.repeat(32));

    expect(measured.savings).toEqual([]);
    expect(measured.noSaving).toEqual(['high', 'balanced', 'maximum']);
    expect(measured.why).toBe('not-smaller');
  });

  it('stops at an unreadable file, which no preset can change', async () => {
    answering({ high: 'unreadable-format', balanced: made(10), maximum: made(10) });

    const measured = await measureSavings(holding(1_000) as never, 'a'.repeat(32));

    expect(measured.why).toBe('unreadable-format');
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('does not encode a preset the photo is already stored at, or a gentler one', async () => {
    answering({ high: made(50_000), balanced: made(40_000), maximum: made(30_000) });

    const measured = await measureSavings(holding(100_000, 'balanced') as never, 'a'.repeat(32));

    expect(measured.noSaving).toEqual(['high', 'balanced']);
    expect(measured.savings.map((saving) => saving.preset)).toEqual(['maximum']);
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('reads a saving under the floor as none', async () => {
    answering({ high: made(97_000), balanced: made(97_000), maximum: made(97_000) });
    expect((await measureSavings(holding(100_000) as never, 'a'.repeat(32))).why).toBe('not-smaller');
    answering({ high: made(7_000), balanced: made(7_000), maximum: made(7_000) });
    expect((await measureSavings(holding(10_000) as never, 'a'.repeat(32))).why).toBe('not-smaller');
  });
});
