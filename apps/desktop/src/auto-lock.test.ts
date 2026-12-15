import { describe, expect, it } from 'vitest';

import {
  AutoLockDecider,
  DEFAULT_BLUR_GRACE_MS,
  DEFAULT_IDLE_MS,
  DEFAULT_LOCK_MODE,
  DEFAULT_POLICY,
  DEFAULT_QUIT_POLICY,
  DEFAULT_SOFT_EXPIRY,
  announcedDeadline,
  quitDeadline,
  effectiveBlurGrace,
  keepsFileChosen,
  softLockDeadline,
} from './auto-lock.js';

const POLICY = { idleMs: 1000, blurGraceMs: 300 };

describe('the defaults', () => {
  it('idles out after five minutes', () => {
    expect(DEFAULT_IDLE_MS).toBe(5 * 60 * 1000);
    expect(DEFAULT_POLICY.idleMs).toBe(DEFAULT_IDLE_MS);
  });

  it('gives blur no longer a grace than idle', () => {
    expect(DEFAULT_BLUR_GRACE_MS).toBe(5 * 60 * 1000);
    expect(DEFAULT_BLUR_GRACE_MS).toBeLessThanOrEqual(DEFAULT_IDLE_MS);
  });

  it('cannot be edited at runtime', () => {
    expect(Object.isFrozen(DEFAULT_POLICY)).toBe(true);
  });
});

describe('arming', () => {
  it('never locks a vault that was never unlocked', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    expect(decider.isArmed).toBe(false);
    expect(decider.shouldLock(1_000_000)).toBeNull();
  });

  it('starts counting from the moment it is armed', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(500);
    expect(decider.shouldLock(1400)).toBeNull();
    expect(decider.shouldLock(1500)).toBe('idle');
  });

  it('stops counting once disarmed', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSuspend();
    decider.disarm();
    expect(decider.shouldLock(10_000)).toBeNull();
  });
});

describe('idle', () => {
  it('fires exactly at the timeout, not before', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    expect(decider.shouldLock(999)).toBeNull();
    expect(decider.shouldLock(1000)).toBe('idle');
  });

  it('is reset by any activity', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteActivity(900);
    expect(decider.shouldLock(1500)).toBeNull();
    expect(decider.shouldLock(1900)).toBe('idle');
  });
});

describe('blur', () => {
  it('locks after the grace period, not immediately', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(100);
    expect(decider.shouldLock(399)).toBeNull();
    expect(decider.shouldLock(400)).toBe('blur');
  });

  it('does not restart its own deadline on a repeated blur', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(100);
    decider.noteBlur(200);
    decider.noteBlur(350);
    expect(decider.shouldLock(400)).toBe('blur');
  });

  it('is cleared by focus', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(100);
    decider.noteFocus(200);
    expect(decider.shouldLock(600)).toBeNull();
  });

  it('is cleared by activity, since input implies presence', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(100);
    decider.noteActivity(200);
    expect(decider.shouldLock(600)).toBeNull();
  });

  it('reports idle rather than blur when a window is left unfocused for ages', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(10);
    expect(decider.shouldLock(5000)).toBe('idle');
  });
});

describe('suspend and screen lock', () => {
  it('locks immediately on suspend, with no grace at all', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSuspend();
    expect(decider.shouldLock(0)).toBe('suspend');
  });

  it('locks immediately on screen lock', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteScreenLock();
    expect(decider.shouldLock(0)).toBe('screen-lock');
  });

  it('cannot be talked out of it by later activity', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSuspend();
    decider.noteActivity(10);
    decider.noteFocus(20);
    expect(decider.shouldLock(30)).toBe('suspend');
  });

  it('outranks a pending deadline', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteBlur(0);
    decider.noteScreenLock();
    expect(decider.shouldLock(2000)).toBe('screen-lock');
  });

  it('is cleared by re-arming, so the next session starts clean', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSuspend();
    decider.disarm();
    decider.arm(100);
    expect(decider.shouldLock(100)).toBeNull();
  });
});

describe('presence measured from the OS', () => {
  it('keeps a vault open while the OS says the user is there', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(0, 0);
    decider.noteSystemIdle(500, 0.4);
    decider.noteSystemIdle(1500, 0.1);
    expect(decider.shouldLock(1500)).toBeNull();
  });

  it('locks on the OS reading once the user really has gone', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(0, 0);
    decider.noteSystemIdle(500, 0.5);
    decider.noteSystemIdle(1300, 1.2);
    expect(decider.shouldLock(1300)).toBe('idle');
  });

  it('never believes a monitor that has not been seen to rise', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    for (let t = 0; t <= 1500; t += 100) decider.noteSystemIdle(t, 0);
    expect(decider.trustsSystemIdle).toBe(false);
    expect(decider.shouldLock(1500)).toBe('idle');
  });

  it('falls back to IPC activity when the host cannot answer at all', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(400, null);
    decider.noteActivity(900);
    expect(decider.shouldLock(1500)).toBeNull();
    expect(decider.shouldLock(1900)).toBe('idle');
  });

  it('ignores the desktop-wide reading while the window is unfocused', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(0, 0);
    decider.noteSystemIdle(100, 0.1);
    decider.noteBlur(100);
    decider.noteSystemIdle(390, 0);
    expect(decider.shouldLock(400)).toBe('blur');
  });

  it('takes the reading as an instant, not as a nudge', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(0, 0);
    decider.noteSystemIdle(100, 0.1);
    decider.noteActivity(900);
    decider.noteSystemIdle(1000, 0.9);
    expect(decider.shouldLock(1800)).toBeNull();
    expect(decider.shouldLock(1900)).toBe('idle');
  });

  it('refuses a nonsense reading rather than trusting it', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.noteSystemIdle(0, 0);
    decider.noteSystemIdle(100, 0.1);
    decider.noteSystemIdle(200, Number.NaN);
    decider.noteSystemIdle(300, -5);
    expect(decider.shouldLock(1000)).toBe('idle');
  });
});

describe('the policy this vault asked for', () => {
  it('is the default until a vault says otherwise', () => {
    expect(new AutoLockDecider().policy).toEqual(DEFAULT_POLICY);
  });

  it('takes effect without restarting the clock', () => {
    const decider = new AutoLockDecider(POLICY, 0);
    decider.arm(0);
    decider.setPolicy({ idleMs: 5000, blurGraceMs: 300 });
    expect(decider.shouldLock(1500)).toBeNull();
    decider.setPolicy({ idleMs: 800, blurGraceMs: 300 });
    expect(decider.shouldLock(1500)).toBe('idle');
  });

  it('never lets looking away count for more than sitting still', () => {
    const decider = new AutoLockDecider({ idleMs: 400, blurGraceMs: 10_000 }, 0);
    decider.arm(0);
    decider.noteBlur(0);
    expect(effectiveBlurGrace(decider.policy)).toBe(400);
    expect(decider.shouldLock(400)).toBe('idle');
  });
});

describe('the file the lock leaves chosen', () => {
  it('keeps it on the soft lock for the three triggers that are deadlines', () => {
    for (const trigger of ['idle', 'blur', 'user'] as const) {
      expect(keepsFileChosen('soft', trigger), trigger).toBe(true);
    }
  });

  it('forgets it when the machine says the user has gone, whatever the setting', () => {
    for (const trigger of ['suspend', 'screen-lock'] as const) {
      expect(keepsFileChosen('soft', trigger), trigger).toBe(false);
      expect(keepsFileChosen('hard', trigger), trigger).toBe(false);
    }
  });

  it('forgets it on the hard lock for every trigger', () => {
    for (const trigger of ['idle', 'blur', 'user', 'suspend', 'screen-lock'] as const) {
      expect(keepsFileChosen('hard', trigger), trigger).toBe(false);
    }
  });

  it('assumes the answer that discloses nothing until a vault says otherwise', () => {
    expect(DEFAULT_LOCK_MODE).toBe('hard');
    expect(keepsFileChosen(DEFAULT_LOCK_MODE, 'idle')).toBe(false);
  });
});

describe('the clock a soft lock may start', () => {
  it('starts none by default: a soft lock waits for its owner', () => {
    expect(DEFAULT_SOFT_EXPIRY.then).toBe('stay');
    expect(softLockDeadline(true, DEFAULT_SOFT_EXPIRY)).toBeNull();
  });

  it('starts one for forgetting the file, after the chosen wait', () => {
    expect(softLockDeadline(true, { then: 'hard', afterMs: 600_000 })).toEqual({
      afterMs: 600_000,
    });
  });

  it('starts none when the lock kept no file, whatever the setting says', () => {
    expect(softLockDeadline(false, { then: 'hard', afterMs: 60_000 })).toBeNull();
    expect(
      softLockDeadline(keepsFileChosen('soft', 'suspend'), { then: 'hard', afterMs: 60_000 }),
    ).toBeNull();
  });
});

describe('the clock that quits a journal left locked', () => {
  it('is off by default', () => {
    expect(DEFAULT_QUIT_POLICY.enabled).toBe(false);
    expect(quitDeadline(DEFAULT_QUIT_POLICY)).toBeNull();
  });

  it('runs for the chosen wait when switched on, whatever the lock kept', () => {
    expect(quitDeadline({ enabled: true, afterMs: 90_000 })).toEqual({ afterMs: 90_000 });
  });
});

describe('what the unlock screen announces', () => {
  it('announces nothing on a blank unlock screen, even with a quit counting', () => {
    expect(announcedDeadline(false, null, 5_000)).toBeNull();
    expect(announcedDeadline(false, 3_000, 5_000)).toBeNull();
  });

  it('announces whichever clock runs out first while a file is held', () => {
    expect(announcedDeadline(true, 3_000, 5_000)).toEqual({ at: 3_000, then: 'hard' });
    expect(announcedDeadline(true, 5_000, 3_000)).toEqual({ at: 3_000, then: 'quit' });
    expect(announcedDeadline(true, null, 3_000)).toEqual({ at: 3_000, then: 'quit' });
    expect(announcedDeadline(true, 3_000, null)).toEqual({ at: 3_000, then: 'hard' });
    expect(announcedDeadline(true, null, null)).toBeNull();
  });
});
