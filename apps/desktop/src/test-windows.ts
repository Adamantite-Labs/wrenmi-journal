export const TEST_WINDOWS_VARIABLE = 'WRENMI_TEST_WINDOWS';
export const TEST_WINDOWS_BACKGROUND = 'background';

export function windowsInBackground(options: {
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
}): boolean {
  return (
    !options.packaged &&
    (options.platform === 'darwin' || options.platform === 'win32') &&
    options.env[TEST_WINDOWS_VARIABLE] === TEST_WINDOWS_BACKGROUND
  );
}

export function outOfSight(
  displays: ReadonlyArray<{ readonly bounds: { readonly x: number; readonly y: number } }>,
  size: { readonly width: number; readonly height: number },
): { x: number; y: number } {
  const left = Math.min(0, ...displays.map((display) => display.bounds.x));
  const top = Math.min(0, ...displays.map((display) => display.bounds.y));
  return { x: left - size.width - 10_000, y: top - size.height - 10_000 };
}
