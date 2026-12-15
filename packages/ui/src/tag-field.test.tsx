// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { TagField } from './TagField.js';

afterEach(cleanup);

function field(tags: readonly string[] = [], known: readonly string[] = []) {
  const onChange = vi.fn<(next: readonly string[]) => void>();
  render(<TagField tags={tags} known={known} onChange={onChange} />);
  return { onChange, input: screen.getByRole('textbox', { name: 'Tags' }) };
}

describe('committing a tag', () => {
  it('takes Enter, which is what a person does', async () => {
    const { onChange, input } = field();
    await userEvent.type(input, 'garden{Enter}');
    expect(onChange).toHaveBeenCalledWith(['garden']);
  });

  it('takes a comma, because that is what the old field taught', async () => {
    const { onChange, input } = field();
    await userEvent.type(input, 'garden,');
    expect(onChange).toHaveBeenCalledWith(['garden']);
  });

  it('commits on the way out, so a typed tag is never silently dropped', async () => {
    const { onChange, input } = field();
    await userEvent.type(input, 'garden');
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(onChange).toHaveBeenCalledWith(['garden']);
  });

  it('ignores an empty commit rather than adding a blank chip', async () => {
    const { onChange, input } = field();
    await userEvent.type(input, '   {Enter}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('collapses stray whitespace, so two spellings do not become two tags', async () => {
    const { onChange, input } = field();
    await userEvent.type(input, '  day   out  {Enter}');
    expect(onChange).toHaveBeenCalledWith(['day out']);
  });

  it('refuses a duplicate, whatever case it is typed in', async () => {
    const { onChange, input } = field(['Garden']);
    await userEvent.type(input, 'garden{Enter}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('splits a pasted list on its commas', async () => {
    const { onChange } = field();
    const input = screen.getByRole('textbox', { name: 'Tags' });
    await userEvent.click(input);
    await userEvent.paste('work, ideas');
    expect(onChange.mock.calls.map((call) => call[0])).toContainEqual(['work']);
  });
});

describe('removing a tag', () => {
  it('names each remove button after the tag it removes', () => {
    field(['work', 'ideas']);
    expect(screen.getByRole('button', { name: 'Remove tag work' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove tag ideas' })).toBeTruthy();
  });

  it('removes the one that was asked for', async () => {
    const { onChange } = field(['work', 'ideas']);
    await userEvent.click(screen.getByRole('button', { name: 'Remove tag work' }));
    expect(onChange).toHaveBeenCalledWith(['ideas']);
  });

  it('takes the last chip on backspace, but only once the field is empty', async () => {
    const { onChange, input } = field(['work']);
    await userEvent.type(input, 'x');
    await userEvent.type(input, '{Backspace}');
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.type(input, '{Backspace}');
    expect(onChange).toHaveBeenCalledWith([]);
  });
});

describe('what you have used before', () => {
  it('offers a near miss as you type, which is the failure being designed out', async () => {
    const { input } = field([], ['garden', 'groceries', 'work']);
    await userEvent.type(input, 'gar');
    const offered = screen.getByRole('list', { name: 'Tags you have used before' });
    expect(within(offered).getByRole('button', { name: 'garden' })).toBeTruthy();
    expect(within(offered).queryByRole('button', { name: 'work' })).toBeNull();
  });

  it('adds the suggestion that was clicked, not the half-typed draft', async () => {
    const { onChange, input } = field([], ['garden']);
    await userEvent.type(input, 'gar');
    await userEvent.click(screen.getByRole('button', { name: 'garden' }));
    expect(onChange).toHaveBeenCalledWith(['garden']);
    expect(onChange).not.toHaveBeenCalledWith(['gar']);
  });

  it('does not offer a tag the entry already carries', async () => {
    const { input } = field(['garden'], ['garden']);
    await userEvent.type(input, 'gar');
    expect(screen.queryByRole('list', { name: 'Tags you have used before' })).toBeNull();
  });

  it('offers nothing at all on an empty field, rather than the whole vault', async () => {
    field([], ['garden', 'work']);
    expect(screen.queryByRole('list', { name: 'Tags you have used before' })).toBeNull();
  });
});

describe('what this field must not do', () => {
  it('keeps spellcheck off, because add-to-dictionary is permanent and plaintext', () => {
    const { input } = field();
    expect(input.getAttribute('spellcheck')).toBe('false');
  });

  it('offers the host no autocomplete history to fill it from', () => {
    const { input } = field();
    expect(input.getAttribute('autocomplete')).toBe('off');
  });
});
