import {
  checkEntryCount,
  type DecoyContentProvider,
  type DecoyEntry,
} from './provider.js';
import { GENERIC_TITLES, TOPICS, VOCAB, type Topic } from './corpus.js';
import { expand, sentence, tidy } from './template.js';
import type { SeededRng } from './rng.js';

export const EVERYDAY_JOURNAL_ID = 'everyday-journal';

const MAX_REDRAWS = 8;

const PARAGRAPH_WEIGHTS: readonly (readonly [number, number])[] = Object.freeze([
  [0.45, 1],
  [0.8, 2],
  [0.95, 3],
  [1, 5],
]);

function weighted(rng: SeededRng, table: readonly (readonly [number, number])[]): number {
  const roll = rng.u32() / 0x1_0000_0000;
  for (const [ceiling, value] of table) {
    if (roll < ceiling) return value;
  }
  return table[table.length - 1]![1];
}

function punctuate(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function makeEntry(rng: SeededRng): DecoyEntry {
  const topicCount = weighted(rng, [
    [0.5, 1],
    [0.85, 2],
    [1, 3],
  ]);
  const topics = rng.shuffled(TOPICS).slice(0, topicCount) as Topic[];

  const pools = new Map<string, string[]>();
  const takenFrom = new Map<string, number>();
  for (const topic of topics) {
    pools.set(topic.id, rng.shuffled(topic.sentences));
    takenFrom.set(topic.id, 0);
  }

  const paragraphs: string[] = [];
  const target = weighted(rng, PARAGRAPH_WEIGHTS);
  for (let p = 0; p < target; p++) {
    const topic = topics[p % topics.length]!;
    const pool = pools.get(topic.id)!;
    let taken = takenFrom.get(topic.id)!;
    const wanted = rng.int(2, 5);
    const lines: string[] = [];
    for (let s = 0; s < wanted && taken < pool.length; s++) {
      lines.push(punctuate(sentence(expand(pool[taken]!, VOCAB, rng))));
      taken += 1;
    }
    takenFrom.set(topic.id, taken);
    if (lines.length > 0) paragraphs.push(lines.join(' '));
  }

  const titleSource = rng.chance(0.25) ? GENERIC_TITLES : topics[0]!.titles;
  const title = sentence(expand(rng.pick(titleSource), VOCAB, rng));

  const tagCount = weighted(rng, [
    [0.3, 0],
    [0.7, 1],
    [0.93, 2],
    [1, 3],
  ]);
  const tags = rng.shuffled([...new Set(topics.flatMap((topic) => topic.tags))]).slice(0, tagCount);

  return Object.freeze({
    title: tidy(title),
    body: paragraphs.join('\n\n'),
    tags: Object.freeze(tags),
  });
}

export const everydayJournalProvider: DecoyContentProvider = Object.freeze({
  id: EVERYDAY_JOURNAL_ID,
  displayName: 'Everyday journal',

  generate(rng: SeededRng, count: number): DecoyEntry[] {
    checkEntryCount(count);
    const entries: DecoyEntry[] = [];
    const seen = new Set<string>();
    for (let k = 0; k < count; k++) {
      let entry = makeEntry(rng.fork(`entry/${String(k)}`));
      for (let attempt = 1; attempt <= MAX_REDRAWS && seen.has(entry.body); attempt++) {
        entry = makeEntry(rng.fork(`entry/${String(k)}#${String(attempt)}`));
      }
      seen.add(entry.body);
      entries.push(entry);
    }
    return entries;
  },
});

export const DECOY_PROVIDERS: readonly DecoyContentProvider[] = Object.freeze([
  everydayJournalProvider,
]);

export function decoyProvider(id: string): DecoyContentProvider | undefined {
  return DECOY_PROVIDERS.find((provider) => provider.id === id);
}
