import type { VerifyResponse } from '@wrenmi/api-contract';

import { PIN_WORDS } from './pin-words.js';
import { T } from './terms.js';

type Kind = VerifyResponse['problems'][number]['kind'];

function sentenceFor(kind: Kind): string {
  switch (kind) {
    case 'metadata-copy':
      return `One of the two copies of what unlocks this ${T.journal} is damaged. The other copy still unlocks it, and locking and unlocking again repairs the damaged one.`;
    case 'page1-header':
      return `Part of this ${T.journal} is still stored the old way. It is updated the next time you unlock it.`;
    case 'entry-title':
    case 'entry-body':
      return 'An entry could not be read.';
    case 'entry-version':
      return 'An earlier version of an entry could not be read. The entry itself is not affected.';
    case 'tag':
    case 'tag-fingerprint':
      return 'A tag could not be read.';
    case 'notebook-title':
      return 'A notebook name could not be read.';
    case 'notebook-position':
      return 'The order of a notebook could not be read. It is shown with the ones never moved, by name.';
    case 'field-definition':
      return 'A custom field could not be read.';
    case 'pin-list':
      return `The list of ${PIN_WORDS.pinned} entries and notebooks could not be read. Your entries and notebooks are not affected.`;
    case 'icon-list':
      return 'The icons on notebooks and tags could not be read. Your notebooks, tags and entries are not affected.';
    case 'spelling-list':
      return 'The words you added to spellcheck could not be read. Your entries are not affected.';
    case 'key-names':
      return 'The names of your security keys could not be read. The keys still work.';
    case 'attachment-key':
    case 'attachment-type':
    case 'attachment-name':
    case 'attachment-chunk':
    case 'attachment-length':
      return 'An attached file could not be read.';
    case 'database':
    case 'table':
      return `Part of this ${T.journal}'s storage could not be read.`;
  }
}

const REPAIRED_BY_UNLOCKING: readonly Kind[] = ['metadata-copy', 'page1-header'];

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export function CheckFindings({ report }: { report: VerifyResponse }) {
  const grouped = new Map<string, number>();
  for (const problem of report.problems) {
    const sentence = sentenceFor(problem.kind);
    grouped.set(sentence, (grouped.get(sentence) ?? 0) + 1);
  }
  const lasting = report.problems.some((problem) => !REPAIRED_BY_UNLOCKING.includes(problem.kind));
  return (
    <div role="alert">
      <p className="failed">
        The check before the backup found {plural(report.problems.length, 'problem', 'problems')} in this {T.journal}.
      </p>
      <ul className="hint">
        {[...grouped].map(([sentence, count]) => (
          <li key={sentence}>
            {sentence}
            {count > 1 ? ` (${String(count)})` : ''}
          </li>
        ))}
      </ul>
      {lasting && (
        <p className="hint">Keep every backup you already have. A backup made before the damage may still be whole.</p>
      )}
    </div>
  );
}
