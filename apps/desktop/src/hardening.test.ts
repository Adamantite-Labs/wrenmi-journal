import { describe, expect, it } from 'vitest';

import {
  captureProtection,
  hostFacts,
  sandboxOff,
  CONTENT_SECURITY_POLICY,
  isInternalNavigation,
  isPrintAccelerator,
  isOpenableExternally,
  permissionDecision,
  securityHeaders,
  webPreferences,
  WINDOW_TITLE,
} from './hardening.js';

const prefs = webPreferences('/opt/wrenmi/preload.cjs', 'wrenmi-ephemeral');

describe('process controls', () => {
  it('isolates the renderer context', () => {
    expect(prefs.contextIsolation).toBe(true);
  });

  it('gives the renderer no Node, in the page or in a worker or a subframe', () => {
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.nodeIntegrationInWorker).toBe(false);
    expect(prefs.nodeIntegrationInSubFrames).toBe(false);
  });

  it('sandboxes the renderer', () => {
    expect(prefs.sandbox).toBe(true);
  });

  it('keeps web security on and insecure content out', () => {
    expect(prefs.webSecurity).toBe(true);
    expect(prefs.allowRunningInsecureContent).toBe(false);
  });

  it('disables devtools, webview and experimental features', () => {
    expect(prefs.devTools).toBe(false);
    expect(prefs.webviewTag).toBe(false);
    expect(prefs.experimentalFeatures).toBe(false);
  });

  it('gives the session no cache to write', () => {
    expect(prefs.cache).toBe(false);
  });

  it('disables spellcheck', () => {
    expect(prefs.spellcheck).toBe(false);
  });

  it('loads a preload script and nothing else from disk', () => {
    expect(prefs.preload).toBe('/opt/wrenmi/preload.cjs');
  });

  it('runs in the partition it is given, so the caller can harden that session', () => {
    expect(prefs.partition).toBe('wrenmi-ephemeral');
    expect(webPreferences('/p.cjs', 'other').partition).toBe('other');
  });

  it('cannot be edited after it is built', () => {
    expect(Object.isFrozen(prefs)).toBe(true);
  });
});

describe('the content security policy', () => {
  it('denies everything by default', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
  });

  it('matches the policy exactly', () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; " +
        "img-src 'self' data: blob:; media-src blob:; font-src 'self'; connect-src 'self'",
    );
  });

  it('plays audio from memory and from nowhere else', () => {
    expect(CONTENT_SECURITY_POLICY).toMatch(/(^|; )media-src blob:(;|$)/);
  });

  it('allows fonts from the bundle and from nowhere else', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("font-src 'self'");
    const directive = CONTENT_SECURITY_POLICY.split('; ').find((d) => d.startsWith('font-src'));
    expect(directive).toBe("font-src 'self'");
  });

  it('allows no remote origin anywhere in the policy', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:\/\//);
    expect(CONTENT_SECURITY_POLICY).not.toContain('*');
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-inline'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
  });

  it('is sent as a header on every response, with the rest of the set', () => {
    const headers = securityHeaders();
    expect(headers['Content-Security-Policy']).toEqual([CONTENT_SECURITY_POLICY]);
    expect(headers['X-Content-Type-Options']).toEqual(['nosniff']);
    expect(headers['X-Frame-Options']).toEqual(['DENY']);
    expect(headers['Referrer-Policy']).toEqual(['no-referrer']);
  });
});

describe('navigation', () => {
  const origin = 'app://wrenmi';

  it('allows the application to navigate within itself', () => {
    expect(isInternalNavigation('app://wrenmi/index.html', origin)).toBe(true);
    expect(isInternalNavigation('app://wrenmi/entries/42', origin)).toBe(true);
  });

  it('refuses every external target', () => {
    for (const url of [
      'https://example.com',
      'http://127.0.0.1:3000',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      expect(isInternalNavigation(url, origin), url).toBe(false);
    }
  });

  it('compares origins rather than string prefixes', () => {
    expect(isInternalNavigation('app://wrenmi.attacker.example/x', origin)).toBe(false);
    expect(isInternalNavigation('https://wrenmi', origin)).toBe(false);
  });

  it('refuses a URL it cannot parse, rather than guessing', () => {
    expect(isInternalNavigation('not a url', origin)).toBe(false);
    expect(isInternalNavigation('', origin)).toBe(false);
  });
});

describe('external links', () => {
  it('opens ordinary web and mail links', () => {
    expect(isOpenableExternally('https://example.com')).toBe(true);
    expect(isOpenableExternally('http://example.com')).toBe(true);
    expect(isOpenableExternally('mailto:someone@example.com')).toBe(true);
  });

  it('refuses schemes the OS would execute', () => {
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'ms-msdt:/id',
      'smb://attacker.example/share',
      'data:text/html,x',
    ]) {
      expect(isOpenableExternally(url), url).toBe(false);
    }
  });
});

describe('permissions', () => {
  it('denies every request, whatever it is for', () => {
    expect(permissionDecision()).toBe(false);
  });
});

describe('window surface', () => {
  it('has one window title, and it is not an entry title', () => {
    expect(WINDOW_TITLE).toBe('Wrenmi Journal');
  });

  it('claims capture protection is enforced only where the OS enforces it', () => {
    expect(captureProtection('darwin')).toBe('enforced');
    expect(captureProtection('win32')).toBe('enforced');
  });

  it('claims nothing at all on Linux, on any display server', () => {
    expect(captureProtection('linux')).toBe('unavailable');
  });

  it('answers `unavailable` for a platform it has never heard of', () => {
    expect(captureProtection('freebsd')).toBe('unavailable');
    expect(captureProtection('aix')).toBe('unavailable');
  });
});

describe('what the security page is told about this machine', () => {
  it('reports capture protection as it was decided, rather than deciding it again', () => {
    expect(hostFacts('linux', captureProtection('linux'), false).captureProtection).toBe('unavailable');
    expect(hostFacts('darwin', captureProtection('darwin'), false).captureProtection).toBe('enforced');
    expect(hostFacts('win32', captureProtection('win32'), false).captureProtection).toBe('enforced');
  });

  it('says the file dialog is recorded outside this application on Linux, and not elsewhere', () => {
    expect(hostFacts('linux', 'unavailable', false).fileDialogRecorded).toBe(true);
    expect(hostFacts('darwin', 'enforced', false).fileDialogRecorded).toBe(false);
    expect(hostFacts('win32', 'enforced', false).fileDialogRecorded).toBe(false);
  });

  it('treats a platform it has never heard of as the worst case', () => {
    const unknown = hostFacts('freebsd', captureProtection('freebsd'), false);
    expect(unknown.platform).toBe('other');
    expect(unknown.fileDialogRecorded).toBe(true);
    expect(unknown.captureProtection).toBe('unavailable');
  });
});

describe('whether Chromium runs without its sandbox', () => {
  const status = (mode: number) => `Name:\twrenmi\nNoNewPrivs:\t1\nSeccomp:\t${String(mode)}\nSeccomp_filters:\t1\n`;
  const on = { platform: 'linux', noSandboxSwitch: false, rendererStatus: status(2) } as const;

  it('is on only where the kernel reports a filter on the renderer', () => {
    expect(sandboxOff(on)).toBe(false);
    expect(sandboxOff({ ...on, rendererStatus: status(0) })).toBe(true);
    expect(sandboxOff({ ...on, rendererStatus: undefined })).toBe(true);
  });

  it('takes the switch at its word on every platform', () => {
    expect(sandboxOff({ ...on, noSandboxSwitch: true })).toBe(true);
    expect(sandboxOff({ platform: 'win32', noSandboxSwitch: true, rendererStatus: undefined })).toBe(true);
    expect(sandboxOff({ platform: 'darwin', noSandboxSwitch: false, rendererStatus: undefined })).toBe(false);
  });
});

describe('printing is off in v1', () => {
  it('swallows the accelerator on every platform, not just the one it was written on', () => {
    expect(isPrintAccelerator({ type: 'keyDown', key: 'p', control: true })).toBe(true);
    expect(isPrintAccelerator({ type: 'keyDown', key: 'P', meta: true })).toBe(true);
  });

  it('leaves an ordinary keystroke alone', () => {
    expect(isPrintAccelerator({ type: 'keyDown', key: 'p' })).toBe(false);
    expect(isPrintAccelerator({ type: 'keyDown', key: 'o', control: true })).toBe(false);
    expect(isPrintAccelerator({ type: 'keyUp', key: 'p', control: true })).toBe(false);
  });
});
