
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; " +
  "img-src 'self' data: blob:; media-src blob:; font-src 'self'; connect-src 'self'";

export function webPreferences(
  preloadPath: string,
  partition: string,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    partition,
    devTools: false,
    spellcheck: false,
    cache: false,
  });
}

// Must match T.App in packages/ui/src/terms.ts.
export const WINDOW_TITLE = 'Wrenmi Journal';

export type CaptureProtection = 'enforced' | 'unavailable';

export function captureProtection(platform: NodeJS.Platform): CaptureProtection {
  return platform === 'darwin' || platform === 'win32' ? 'enforced' : 'unavailable';
}

export function hostFacts(
  platform: NodeJS.Platform,
  protection: CaptureProtection,
  sandboxOff: boolean,
): {
  readonly platform: 'linux' | 'darwin' | 'win32' | 'other';
  readonly captureProtection: CaptureProtection;
  readonly fileDialogRecorded: boolean;
  readonly sandboxOff: boolean;
} {
  const known =
    platform === 'linux' || platform === 'darwin' || platform === 'win32' ? platform : 'other';
  return {
    platform: known,
    captureProtection: protection,
    fileDialogRecorded: known === 'linux' || known === 'other',
    sandboxOff,
  };
}

export function sandboxOff(input: {
  readonly platform: NodeJS.Platform;
  readonly noSandboxSwitch: boolean;
  readonly rendererStatus: string | undefined;
}): boolean {
  if (input.noSandboxSwitch) return true;
  if (input.platform !== 'linux') return false;
  return input.rendererStatus === undefined || !/^Seccomp:\s*2$/m.test(input.rendererStatus);
}

export function isPrintAccelerator(input: {
  readonly type?: string;
  readonly key?: string;
  readonly control?: boolean;
  readonly meta?: boolean;
}): boolean {
  if (input.type !== undefined && input.type !== 'keyDown') return false;
  if (input.key?.toLowerCase() !== 'p') return false;
  return input.control === true || input.meta === true;
}

export function isInternalNavigation(url: string, appOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  let app: URL;
  try {
    app = new URL(appOrigin);
  } catch {
    return false;
  }

  return parsed.protocol === app.protocol && parsed.host === app.host;
}

const OPENABLE_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

export function isOpenableExternally(url: string): boolean {
  try {
    return OPENABLE_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function permissionDecision(): boolean {
  return false;
}

export function securityHeaders(): Readonly<Record<string, string[]>> {
  return Object.freeze({
    'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
    'X-Content-Type-Options': ['nosniff'],
    'X-Frame-Options': ['DENY'],
    'Referrer-Policy': ['no-referrer'],
  });
}
