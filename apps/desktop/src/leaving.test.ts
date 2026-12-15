import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OWN_FILES, planLeaving } from './leaving.js';

describe('what leaving removes', () => {
  it('removes the whole data directory when the build owns it', () => {
    const plan = planLeaving('/home/u/.config/Wrenmi Journal', true);
    expect(plan.directoryAtExit).toBe('/home/u/.config/Wrenmi Journal');
  });

  it('never removes the directory of an unpackaged build, which is shared', () => {
    const plan = planLeaving('/home/u/.config/Electron', false);
    expect(plan.directoryAtExit).toBeNull();
  });

  it('still removes its own named files when the directory stays', () => {
    const plan = planLeaving('/home/u/.config/Electron', false);
    expect(plan.files).toContain(join('/home/u/.config/Electron', 'device'));
    expect(plan.files).toContain(join('/home/u/.config/Electron', 'window.json'));
  });

  it('names every file this application writes outside a container', () => {
    expect([...OWN_FILES].sort()).toEqual(
      ['device', 'portable-disclosed', 'window.json'].sort(),
    );
  });

  it('names no registry file, because none is written any more', () => {
    expect(OWN_FILES).not.toContain('registry.enc');
    expect(OWN_FILES).not.toContain('registry.enc.tmp');
    expect(OWN_FILES.filter((name) => name.includes('registry'))).toEqual([]);
  });

  it('removes the window position, which is no longer inside the registry', () => {
    expect(OWN_FILES).toContain('window.json');
    expect(planLeaving('/home/u/.config/Wrenmi Journal', true).files).toContain(
      join('/home/u/.config/Wrenmi Journal', 'window.json'),
    );
  });

  it('freezes the plan, so one action has one plan', () => {
    expect(Object.isFrozen(planLeaving('/x', true))).toBe(true);
  });
});
