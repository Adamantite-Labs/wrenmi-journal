// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { ConnectScreen, TouchScreen } from './key-screens.js';

afterEach(cleanup);

const touch = 'Touch the button on your Token2 key.';

describe('a key’s screens', () => {
  it('says to touch now only while the key waits for it', () => {
    render(<TouchScreen touch={touch} progress={{ pin: 'unasked', touchNow: false, touched: false, touches: 0 }} />);
    expect(screen.getByRole('heading').textContent).not.toMatch(/^Now/);
    cleanup();
    render(<TouchScreen touch={touch} progress={{ pin: 'accepted', touchNow: true, touched: false, touches: 0 }} />);
    expect(screen.getByRole('heading', { name: 'Now touch your key' })).toBeTruthy();
  });

  it('counts a step that takes two touches, from the touches the key has had', () => {
    render(<TouchScreen touch={touch} of={2} progress={{ pin: 'unasked', touchNow: true, touched: false, touches: 0 }} />);
    expect(screen.getByRole('heading', { name: 'Touch 1 of 2' })).toBeTruthy();
    cleanup();
    render(<TouchScreen touch={touch} of={2} progress={{ pin: 'unasked', touchNow: false, touched: true, touches: 1 }} />);
    expect(screen.getByRole('heading').textContent).toMatch(/next touch/);
    expect(screen.getByText('Touch 1: done')).toBeTruthy();
    cleanup();
    render(<TouchScreen touch={touch} of={2} progress={{ pin: 'unasked', touchNow: true, touched: true, touches: 1 }} />);
    expect(screen.getByRole('heading', { name: 'Touch 2 of 2' })).toBeTruthy();
  });

  it('asks for one key at a time when several are plugged in', () => {
    render(<ConnectScreen looking={false} several onAgain={() => undefined} />);
    expect(screen.getByRole('status').textContent).toMatch(/Unplug all but one/);
  });

  it("says Windows' permission was declined, and its button asks for it again", () => {
    let asked = 0;
    render(<ConnectScreen looking={false} several={false} windowsRefused onAgain={() => (asked += 1)} />);
    expect(screen.getByRole('status').textContent).toMatch(/Windows did not give .+ permission to use a security key/);
    screen.getByRole('button', { name: 'Ask Windows again' }).click();
    expect(asked).toBe(1);
  });
});
