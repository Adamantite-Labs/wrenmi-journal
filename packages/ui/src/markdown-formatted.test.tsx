// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { MarkdownFormatted } from './MarkdownFormatted.js';

afterEach(cleanup);

const text = (words: string, marks?: unknown[]) => ({ type: 'text', text: words, ...(marks === undefined ? {} : { marks }) });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });

const CONTENT = [
  { type: 'heading', attrs: { level: 2 }, content: [text('Plan')] },
  para(text('Buy '), text('bread', [{ type: 'bold' }]), text(' at '), text('the shop', [{ type: 'link', attrs: { href: 'https://example.com/shop', title: null } }])),
  para(text('not this', [{ type: 'link', attrs: { href: 'javascript:alert(1)', title: null } }])),
  { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [para(text('Milk'))] }] },
  { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [para(text('Third'))] }] },
  {
    type: 'table',
    content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', attrs: { align: 'right' }, content: [para(text('Cost'))] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', attrs: { align: null }, content: [para(text('£2'))] }] },
    ],
  },
  { type: 'keptAsWritten', attrs: { reason: 'html' }, text: '<script>window.ran = true</script><img src="https://example.com/x.png">' },
  para({ type: 'webPicture', attrs: { src: 'https://example.com/cat.png', alt: 'A cat' } }),
  para({ type: 'attachmentImage', attrs: { blobId: 'a'.repeat(32), alt: 'Beach', width: null } }),
  para({ type: 'wikiLink', attrs: { target: 'Taxes', heading: null, label: null } }),
  para({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: 'b'.repeat(32), label: 'the trip' } }),
  { type: 'callout', attrs: { kind: 'note', title: 'Remember', fold: null }, content: [para(text('Inside'))] },
  { type: 'codeBlock', attrs: { language: 'js' }, text: 'let x = 1;' },
  { type: 'somethingNew', content: [text('Unknown words')] },
];

function draw(onLink = vi.fn()) {
  render(<MarkdownFormatted content={CONTENT} frontMatter={'title: Plan\ntags: [home]'} label="Formatted Plan.md" onLink={onLink} />);
  return { view: screen.getByLabelText('Formatted Plan.md'), onLink };
}

describe('a Markdown file formatted', () => {
  it('draws the vocabulary', () => {
    const { view } = draw();
    expect(within(view).getByRole('heading', { level: 2, name: 'Plan' })).toBeTruthy();
    expect(view.querySelector('strong')?.textContent).toBe('bread');
    expect(within(view).getByRole('checkbox', { name: 'Done' })).toHaveProperty('disabled', true);
    expect(view.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(within(view).getByRole('columnheader', { name: 'Cost' }).style.textAlign).toBe('right');
    expect(within(view).getByRole('cell', { name: '£2' })).toBeTruthy();
    expect(view.querySelector('.md-callout')?.textContent).toBe('RememberInside');
    expect(view.querySelector('.md-code')?.textContent).toBe('let x = 1;');
    expect(view.querySelector('.md-front-matter')?.textContent).toBe('title: Plan\ntags: [home]');
    expect(within(view).getByText('Unknown words')).toBeTruthy();
  });

  it('fetches nothing and runs nothing: HTML is its words, pictures their names or addresses', () => {
    const { view } = draw();
    expect(view.querySelector('script, img, iframe, object, embed')).toBeNull();
    expect(view.querySelector('.md-kept')?.textContent).toContain('<script>window.ran = true</script>');
    expect((window as { ran?: boolean }).ran).toBeUndefined();
    expect(within(view).getByText('Picture at https://example.com/cat.png')).toBeTruthy();
    expect(within(view).getByText('Picture: Beach')).toBeTruthy();
  });

  it('follows nothing into a journal, and a web link only through the question', async () => {
    const { view, onLink } = draw();
    expect(within(view).getByText('Taxes').closest('button')).toBeNull();
    expect(within(view).getByText('Link: the trip').closest('button')).toBeNull();
    expect(within(view).getByText('not this').closest('button, a')).toBeNull();
    await userEvent.click(within(view).getByRole('button', { name: 'the shop' }));
    expect(onLink).toHaveBeenCalledWith('https://example.com/shop');
  });
});
