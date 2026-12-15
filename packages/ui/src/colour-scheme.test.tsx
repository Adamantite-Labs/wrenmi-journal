// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { drawDark, mixedRule, watchAppearance } from './appearance.js';
import { fakeBackend } from './fake-backend.js';
import { openJournal, openSettings } from './test-nav.js';

const asked = vi.fn<(scheme: string) => Promise<void>>(() => Promise.resolve());

beforeEach(() => {
  asked.mockClear();
  (globalThis as { wrenmi?: unknown }).wrenmi = { colourScheme: asked };
});

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
  delete document.documentElement.dataset['theme'];
  delete document.documentElement.dataset['themes'];
  delete document.documentElement.dataset['tint'];
  delete document.documentElement.dataset['accent'];
  delete document.documentElement.dataset['typeface'];
  delete document.documentElement.dataset['scheme'];
  document.getElementById('test-theme')?.remove();
});

function offerThemes(): void {
  document.documentElement.dataset['theme'] = 'dusk';
  document.documentElement.dataset['themes'] = 'dusk';
}

const radioIn = (group: string, name: string) =>
  within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name });

describe('Theme', () => {
  it('offers Dusk, chosen, with its styles, accents and typography, where the page names no theme', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(group).getAllByRole('radio')).toHaveLength(1);
    expect(radioIn('Theme', 'Dusk')).toHaveProperty('checked', true);
    expect(screen.getByRole('radiogroup', { name: 'Style' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Accent colour' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Typography' })).toBeTruthy();
  });

  it('saves a typography and puts it on', async () => {
    offerThemes();
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const faces = within(screen.getByRole('radiogroup', { name: 'Typography' })).getAllByRole('radio');
    expect(faces.map((radio) => radio.getAttribute('value'))).toEqual(['none', 'bricolage', 'gabarito', 'national-park', 'petrona']);
    expect(radioIn('Typography', 'Inter')).toHaveProperty('checked', true);

    await userEvent.click(radioIn('Typography', 'Bricolage Grotesque'));
    await waitFor(() => expect(document.documentElement.dataset['typeface']).toBe('bricolage'));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { typeface: 'bricolage' } });

    await userEvent.click(radioIn('Typography', 'Inter'));
    await waitFor(() => expect(document.documentElement.dataset['typeface']).toBeUndefined());
  });

  it('puts the journal’s typography on when it opens', async () => {
    offerThemes();
    await openJournal(fakeBackend({ view: { typeface: 'bricolage' } }));
    await waitFor(() => expect(document.documentElement.dataset['typeface']).toBe('bricolage'));
  });

  it('draws the interface’s own theme for one it does not offer, with the style and accent kept', async () => {
    offerThemes();
    await openSettings(fakeBackend({ view: { theme: 'classic', tint: 'fern', accent: 'mint' } }), 'Look & feel');
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBe('fern'));
    expect(document.documentElement.dataset['theme']).toBe('dusk');
    expect(document.documentElement.dataset['accent']).toBe('mint');
    expect(within(screen.getByRole('radiogroup', { name: 'Theme' })).getAllByRole('radio')).toHaveLength(1);
    expect(radioIn('Theme', 'Dusk')).toHaveProperty('checked', true);
  });

  it('saves an accent and puts it on', async () => {
    offerThemes();
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const group = screen.getByRole('radiogroup', { name: 'Accent colour' });
    expect(group.querySelectorAll('input[type="radio"]')).toHaveLength(13);
    expect(screen.getByRole('radio', { name: 'Gunmetal' })).toHaveProperty('checked', true);

    await userEvent.click(screen.getByRole('radio', { name: 'Blue jeans' }));
    await waitFor(() => expect(document.documentElement.dataset['accent']).toBe('blue-jeans'));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { accent: 'blue-jeans' } });

    await userEvent.click(screen.getByRole('radio', { name: 'Gunmetal' }));
    await waitFor(() => expect(document.documentElement.dataset['accent']).toBeUndefined());
  });

  it('puts the journal’s accent on when it opens', async () => {
    offerThemes();
    await openJournal(fakeBackend({ view: { accent: 'mint' } }));
    await waitFor(() => expect(document.documentElement.dataset['accent']).toBe('mint'));
  });

  it('saves a style and puts it on', async () => {
    offerThemes();
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const styles = within(screen.getByRole('radiogroup', { name: 'Style' })).getAllByRole('radio');
    expect(styles.map((radio) => radio.getAttribute('value'))).toEqual(['classic', 'none', 'graphite', 'tide', 'fern']);
    expect(radioIn('Style', 'Graphite')).toHaveProperty('checked', true);
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBe('graphite'));

    await userEvent.click(radioIn('Style', 'Fern'));
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBe('fern'));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { tint: 'fern' } });

    await userEvent.click(radioIn('Style', 'Dusk'));
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBeUndefined());
  });

  it('offers the classic look as a style, its own accent its blue', async () => {
    offerThemes();
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    await userEvent.click(radioIn('Style', 'Classic'));
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBe('classic'));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { tint: 'classic' } });
    expect(radioIn('Accent colour', 'Classic blue')).toHaveProperty('checked', true);
  });

  it('gives every style the same pool, its own colour first', async () => {
    offerThemes();
    const backend = fakeBackend({ view: { tint: 'graphite' } });
    await openSettings(backend, 'Look & feel');
    const names = () => within(screen.getByRole('radiogroup', { name: 'Accent colour' })).getAllByRole('radio').map((r) => r.getAttribute('aria-label'));
    expect(names()[0]).toBe('Gunmetal');
    const pool = new Set(names());
    await userEvent.click(radioIn('Style', 'Fern'));
    await waitFor(() => expect(names()[0]).toBe('Fern green'));
    expect(new Set(names())).toEqual(pool);

    await userEvent.click(radioIn('Accent colour', 'Orchid'));
    await waitFor(() => expect(document.documentElement.dataset['accent']).toBe('orchid'));
    await userEvent.click(radioIn('Style', 'Dusk'));
    await waitFor(() => expect(document.documentElement.dataset['accent']).toBeUndefined());
    expect(radioIn('Accent colour', 'Orchid')).toHaveProperty('checked', true);
  });

  it('puts the journal’s style on when it opens', async () => {
    offerThemes();
    await openJournal(fakeBackend({ view: { tint: 'graphite' } }));
    await waitFor(() => expect(document.documentElement.dataset['tint']).toBe('graphite'));
  });

  it('draws the sidebar dark beside a light journal, with the style’s dark values', async () => {
    offerThemes();
    const theme = document.createElement('style');
    theme.id = 'test-theme';
    theme.textContent =
      "@media (prefers-color-scheme: dark) { :root[data-theme='dusk'] { --bg: #111111; --text: #eeeeee; } " +
      ":root[data-theme='dusk'][data-tint='graphite'] { --bg: #2d3142; } }";
    document.head.append(theme);
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');

    await userEvent.click(screen.getByRole('radio', { name: 'Mixed' }));
    await waitFor(() => expect(asked).toHaveBeenLastCalledWith('light'));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { colourScheme: 'mixed' } });
    expect(document.documentElement.dataset['scheme']).toBe('mixed');
    const drawn = mixedRule;
    expect(drawn()).toContain('--bg: #2d3142');
    expect(drawn()).toContain('--text: #eeeeee');

    await userEvent.click(radioIn('Style', 'Dusk'));
    await waitFor(() => expect(drawn()).toContain('--bg: #111111'));

    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    await waitFor(() => expect(document.documentElement.dataset['scheme']).toBeUndefined());
  });

  it('draws what is marked always dark in the theme’s dark values, following its tint', async () => {
    const theme = document.createElement('style');
    theme.id = 'test-theme';
    theme.textContent =
      "@media (prefers-color-scheme: dark) { :root[data-theme='dusk'] { --bg: #111111; } " +
      ":root[data-theme='dusk'][data-tint='graphite'] { --bg: #2d3142; } }";
    document.head.append(theme);
    const always = () =>
      [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .map((rule) => rule.cssText)
        .find((text) => text.startsWith('[data-always-dark]')) ?? '';

    watchAppearance();
    document.documentElement.dataset['theme'] = 'dusk';
    await waitFor(() => expect(always()).toContain('--bg: #111111'));
    document.documentElement.dataset['tint'] = 'graphite';
    await waitFor(() => expect(always()).toContain('--bg: #2d3142'));
    drawDark();
  });
});
