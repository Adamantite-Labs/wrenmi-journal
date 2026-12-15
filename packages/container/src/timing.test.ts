import { randomFillSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  ascii,
  deriveKek,
  deriveKpw,
  generateSlotKeys,
  hkdfSha512,
  sealAuthWrap,
  type Argon2idFn,
} from '@wrenmi/core';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, SLOT_COUNT, SLOT_META_BYTES } from './geometry.js';
import { SLOT_HEADER_NONCE_OFFSET, newSlotHeader, sealSlotHeader } from './slot-header.js';
import { readerFor, unlockContainer } from './unlock.js';

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const TRIALS = Number(process.env.WJ_TIMING_TRIALS ?? 1_000);

const WARMUP = 200;

const PASSWORD = ascii('correct horse battery staple');
const WRONG = ascii('correct horse battery stapld');

const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(Uint8Array.from([...password, ...salt]), ascii('timing/stub'), params.dkLen),
  );

async function containerWithVault(): Promise<Uint8Array> {
  const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 1024 });
  const bytes = created.bytes;
  const slot = created.geometry.slots[2]!;

  const keys = generateSlotKeys(random);
  const kPw = await deriveKpw(argon2id, PASSWORD, created.fileSalt);
  bytes.set(sealAuthWrap(deriveKek([kPw]), 2, 0, keys.headerKey, random), slot.offset);
  bytes.set(
    sealSlotHeader(keys.headerKey, newSlotHeader(random, keys.masterKey, Date.now()), random),
    slot.offset + SLOT_HEADER_NONCE_OFFSET,
  );
  return bytes;
}

interface Sample {
  readonly median: number;
  readonly mean: number;
  readonly p90: number;
}

function summarise(samples: number[]): Sample {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length / 2)]!,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    p90: sorted[Math.floor(sorted.length * 0.9)]!,
  };
}

async function time(bytes: Uint8Array, password: Uint8Array, trials: number): Promise<number[]> {
  const read = readerFor(bytes);
  const samples: number[] = [];
  for (let i = 0; i < trials + WARMUP; i++) {
    const started = performance.now();
    await unlockContainer({ read, fileSize: bytes.length, password, argon2id });
    if (i >= WARMUP) samples.push(performance.now() - started);
  }
  return samples;
}

describe('unlock takes the same time whatever the answer is', () => {
  it(
    `is indistinguishable across correct / wrong / empty-slot / wrong-file over ${String(TRIALS)} trials`,
    async () => {
      const occupied = await containerWithVault();
      const empty = createContainer(random, {
        regionBytes: QUANTUM_BYTES,
        tailBytes: 1024,
      }).bytes;
      const jpeg = Buffer.from('ffd8ffe000104a46494600010101006000600000ffdb', 'hex');

      const cases = {
        correct: await time(occupied, PASSWORD, TRIALS),
        wrong: await time(occupied, WRONG, TRIALS),
        emptyContainer: await time(empty, PASSWORD, TRIALS),
        wrongFile: await time(jpeg, PASSWORD, TRIALS),
      };

      const stats = Object.fromEntries(
        Object.entries(cases).map(([name, samples]) => [name, summarise(samples)]),
      ) as Record<keyof typeof cases, Sample>;

      for (const [name, stat] of Object.entries(stats)) {
        console.log(
          `${name.padEnd(15)} median ${stat.median.toFixed(4)} ms  mean ${stat.mean.toFixed(4)} ms  p90 ${stat.p90.toFixed(4)} ms`,
        );
      }

      const medians = Object.values(stats).map((s) => s.median);
      const slowest = Math.max(...medians);
      const fastest = Math.min(...medians);

      expect((slowest - fastest) / fastest).toBeLessThan(0.25);

      expect(stats.wrongFile.median).toBeGreaterThan(fastest * 0.75);
    },
    1_800_000,
  );

  it('does the same number of AEAD trials whether or not a wrap matches', async () => {
    const occupied = await containerWithVault();
    const empty = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 1024 }).bytes;

    let opens = 0;
    const counting: Argon2idFn = async (password, salt, params) => {
      opens++;
      return Promise.resolve(
        hkdfSha512(Uint8Array.from([...password, ...salt]), ascii('timing/stub'), params.dkLen),
      );
    };

    const evaluations = async (bytes: Uint8Array, password: Uint8Array): Promise<number> => {
      opens = 0;
      await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password,
        argon2id: counting,
      });
      return opens;
    };

    const onSuccess = await evaluations(occupied, PASSWORD);
    expect(await evaluations(occupied, WRONG)).toBe(onSuccess);
    expect(await evaluations(empty, PASSWORD)).toBe(onSuccess);
    expect(await evaluations(new Uint8Array(40), PASSWORD)).toBe(onSuccess);
  });

  it('reads the same bytes whatever the file turns out to be', async () => {
    const occupied = await containerWithVault();
    const reads = async (bytes: Uint8Array, password: Uint8Array): Promise<string[]> => {
      const base = readerFor(bytes);
      const calls: string[] = [];
      await unlockContainer({
        read: (offset, length) => {
          calls.push(`${String(offset)}+${String(length)}`);
          return base(offset, length);
        },
        fileSize: bytes.length,
        password,
        argon2id,
      });
      return calls;
    };

    const onSuccess = await reads(occupied, PASSWORD);
    const onFailure = await reads(occupied, WRONG);
    const blocks = 1 + SLOT_COUNT * 2;
    expect(onSuccess.slice(0, blocks)).toEqual(onFailure.slice(0, blocks));
    expect(onFailure).toHaveLength(blocks);
    expect(onSuccess.filter((call) => call.endsWith(`+${String(SLOT_META_BYTES)}`))).toHaveLength(SLOT_COUNT * 2);
  });
});
