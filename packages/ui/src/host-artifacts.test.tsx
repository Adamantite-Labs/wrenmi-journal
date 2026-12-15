// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { App } from './App.js';
import { fakeBackend } from './fake-backend.js';
import { ONLY_REMEDY, hostArtifacts, type HostPlatform } from './host-artifacts.js';
import type { HostFacts } from './transport.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const PLATFORMS: readonly HostPlatform[] = ['linux', 'darwin', 'win32', 'other'];

describe('what each platform records', () => {
  it.each(PLATFORMS)('gives %s a summary and at least one artifact', (platform) => {
    const artifacts = hostArtifacts(platform);
    expect(artifacts.summary.length).toBeGreaterThan(20);
    expect(artifacts.items.length).toBeGreaterThan(0);
  });

  it('names the artifacts for each platform', () => {
    const windows = hostArtifacts('win32').items.join(' ');
    expect(windows).toMatch(/Prefetch/i);
    expect(windows).toMatch(/Amcache|compatibility cache/i);
    expect(windows).toMatch(/UserAssist/i);
    expect(windows).toMatch(/SRUM/i);

    const mac = hostArtifacts('darwin').items.join(' ');
    expect(mac).toMatch(/Gatekeeper/i);
    expect(mac).toMatch(/knowledgeC/i);
    expect(mac).toMatch(/quarantine/i);

    const linux = hostArtifacts('linux').items.join(' ');
    expect(linux).toMatch(/AppImage/i);
    expect(linux).toMatch(/journal/i);
    expect(linux).toMatch(/history/i);
  });

  it('names what a Mac was measured keeping, not only what was expected', () => {
    const mac = hostArtifacts('darwin').items.join(' ');
    expect(mac).toMatch(/preferences file/i);
    expect(mac).toMatch(/graphics driver/i);
    expect(mac).toMatch(/LaunchServices/i);
  });

  it('tells an unrecognised platform to assume the most, not the least', () => {
    const other = hostArtifacts('other');
    expect(other.summary).toMatch(/assume the most/i);
    expect(other.items.join(' ')).toMatch(/not ours to erase|not by this application/i);
  });

  it('offers no remedy but the known one', () => {
    expect(ONLY_REMEDY).toMatch(/machine you control|live boot|boot from your own/i);
    expect(ONLY_REMEDY).toMatch(/not the thing writing them/i);
  });
});

describe('what a launch opens on', () => {
  it('opens on the door, with no screen before it, on a desktop host', async () => {
    const host: HostFacts = {
      platform: 'linux',
      captureProtection: 'unavailable',
      fileDialogRecorded: true,
      sandboxOff: false,
      version: '1.0.0',
    };
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      host: () => Promise.resolve(host),
      portableNotice: () => Promise.resolve({ show: true }),
    };
    render(<App transport={fakeBackend({ unlocked: false })} />);

    await waitFor(() => {
      expect(screen.queryByText(/starting…/i)).toBeNull();
    });
    expect(screen.queryByText(/removable media/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /^continue$/i })).toBeNull();
  });
});
