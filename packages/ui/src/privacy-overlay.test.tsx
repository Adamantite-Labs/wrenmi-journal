// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { PrivacyOverlay } from './PrivacyOverlay.js';

afterEach(cleanup);

function fire(type: 'blur' | 'focus'): void {
  fireEvent(window, new Event(type));
}

describe('the cover over a window that lost focus', () => {
  it('is absent while the window is focused', () => {
    render(<PrivacyOverlay covered />);
    expect(screen.queryByTestId('privacy-overlay')).toBeNull();
  });

  it('covers the window as soon as it loses focus', () => {
    render(<PrivacyOverlay covered />);
    fire('blur');
    expect(screen.getByTestId('privacy-overlay')).not.toBeNull();
  });

  it('goes away again when the window comes back', () => {
    render(<PrivacyOverlay covered />);
    fire('blur');
    fire('focus');
    expect(screen.queryByTestId('privacy-overlay')).toBeNull();
  });

  it('says nothing at all while it is up', () => {
    render(<PrivacyOverlay covered />);
    fire('blur');
    const cover = screen.getByTestId('privacy-overlay');
    expect(cover.textContent).toBe('');
    expect(cover.children.length).toBe(0);
  });

  it('is hidden from assistive technology rather than announced', () => {
    render(<PrivacyOverlay covered />);
    fire('blur');
    expect(screen.getByTestId('privacy-overlay').getAttribute('aria-hidden')).toBe('true');
  });

  it('stops listening when it is unmounted', () => {
    const view = render(<PrivacyOverlay covered />);
    view.unmount();
    expect(() => fire('blur')).not.toThrow();
  });

  it('stays away on blur when the vault has the cover switched off', () => {
    render(<PrivacyOverlay covered={false} />);
    fire('blur');
    expect(screen.queryByTestId('privacy-overlay')).toBeNull();
  });

  it('appears on the next blur when the setting is switched back on', () => {
    const view = render(<PrivacyOverlay covered={false} />);
    fire('blur');
    view.rerender(<PrivacyOverlay covered />);
    expect(screen.getByTestId('privacy-overlay')).not.toBeNull();
  });

  it('uncovers a blurred window the moment the setting is switched off', () => {
    const view = render(<PrivacyOverlay covered />);
    fire('blur');
    view.rerender(<PrivacyOverlay covered={false} />);
    expect(screen.queryByTestId('privacy-overlay')).toBeNull();
  });
});
