import { describe, expect, it } from 'vitest';

import {
  AttachmentImage,
  MIN_WIDTH_PX,
  PAGE_LABELS,
  WIDTHS,
  parseWidth,
  settleWidth,
} from './AttachmentImage.js';

function widthAttribute(): {
  default: unknown;
  parseHTML?: (element: HTMLElement) => unknown;
} {
  const attributes = AttachmentImage.config.addAttributes!.call({
    name: 'attachmentImage',
  } as never) as Record<string, { default: unknown; parseHTML?: (el: HTMLElement) => unknown }>;
  return attributes['width']!;
}

function elementWith(value: string | null): HTMLElement {
  return { getAttribute: (name: string) => (name === 'data-width' ? value : null) } as HTMLElement;
}

describe('a picture s width on the page', () => {
  it('defaults to the natural width, so nothing already stored changes', () => {
    expect(widthAttribute().default).toBeNull();
  });

  it('keeps a width it recognises: the old names, and whole pixels', () => {
    const parse = widthAttribute().parseHTML!;
    for (const width of WIDTHS) {
      expect(parse(elementWith(width))).toBe(width);
    }
    expect(parse(elementWith('480'))).toBe(480);
    expect(parseWidth(620)).toBe(620);
  });

  it('falls back to the natural width for anything it does not recognise', () => {
    const parse = widthAttribute().parseHTML!;
    for (const bad of ['huge', 'SMALL', '100%', '640px', '', 'w-small', '../../etc', '12.5', '-300', '1', '999999']) {
      expect(parse(elementWith(bad)), `${bad} was accepted`).toBeNull();
    }
    expect(parse(elementWith(null))).toBeNull();
  });

  it('serialises the width as a data attribute and never as a style or a src', () => {
    const html = AttachmentImage.config.renderHTML!.call({ name: 'attachmentImage' } as never, {
      HTMLAttributes: { blobId: 'abc', alt: null, width: 'small' },
      node: {} as never,
    } as never) as [string, Record<string, unknown>];

    expect(html[0]).toBe('span');
    expect(html[1]['data-width']).toBe('small');
    expect(html[1]['src']).toBeUndefined();
    expect(html[1]['style']).toBeUndefined();
  });

  it('keeps the width attribute out of a re-encode s way', () => {
    const attributes = AttachmentImage.config.addAttributes!.call({
      name: 'attachmentImage',
    } as never) as Record<string, unknown>;

    expect(Object.keys(attributes).sort()).toEqual(['alt', 'blobId', 'source', 'width']);
  });

  it('rounds a drag to ten pixels, and never below the narrowest', () => {
    expect(settleWidth(487, 1200)).toBe(490);
    expect(settleWidth(120, 1200)).toBe(MIN_WIDTH_PX);
    expect(settleWidth(120, 200)).toBeNull();
    expect(settleWidth(1197, 1200)).toBeNull();
    expect(settleWidth(1200, 1200)).toBeNull();
  });

  it('never describes itself in words that could be read as the file', () => {
    const forbidden = /\b(compress|optimis|optimiz|quality|smaller|shrink|reduce|MB|KB|byte|file|size of|storage|space)\b/i;
    for (const label of Object.values(PAGE_LABELS)) {
      expect(label, `"${label}" reads like it changes the file`).not.toMatch(forbidden);
      expect(label.toLowerCase()).toMatch(/\bon (the )?page\b/);
    }
  });
});
