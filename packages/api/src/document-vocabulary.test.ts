import { describe, expect, it } from 'vitest';

import * as contract from '@wrenmi/api-contract';
import { markdown } from '@wrenmi/core';

describe('an entry document’s vocabulary', () => {
  it('names the same nodes, with the same content, on both sides', () => {
    expect(contract.DOCUMENT_NODES).toEqual(markdown.NODES);
  });

  it('names the same marks', () => {
    expect([...contract.DOCUMENT_MARKS]).toEqual([...markdown.MARKS]);
  });

  it('names the same reasons for keeping something as written', () => {
    expect([...contract.KEPT_REASONS]).toEqual([...markdown.KEPT_REASONS]);
  });
});
