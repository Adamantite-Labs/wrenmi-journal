import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadFido2, type Fido2 } from './fido2.js';

export interface VirtualKeyOptions {
  readonly pin?: string;
  readonly alwaysUv?: boolean;
  readonly makeCredUvNotRqd?: boolean;
  readonly denyTouch?: boolean;
  readonly touchMs?: number;
}

export interface VirtualKeyState {
  readonly residentCredentials: number;
  readonly credentialsMade: number;
  readonly touches: number;
  readonly pinRetries: number;
  readonly lastUserVerified: boolean;
}

interface VirtualControls {
  virtualKey(name: string, options: VirtualKeyOptions): string;
  virtualKeyState(name: string): VirtualKeyState;
  setVirtualKey(name: string, options: Pick<VirtualKeyOptions, 'alwaysUv' | 'denyTouch' | 'makeCredUvNotRqd'>): void;
  makeResidentCredential(
    path: string,
    rpId: string,
    userId: Uint8Array,
    clientDataHash: Uint8Array,
    pin: string | null,
  ): Promise<Uint8Array>;
}

export const fido2TestAddonPath = (): string =>
  join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_fido2_test.node');

export const fido2TestBuilt = (): boolean => existsSync(fido2TestAddonPath());

export interface VirtualKeys {
  readonly fido2: Fido2;
  create(name: string, options?: VirtualKeyOptions): string;
  state(name: string): VirtualKeyState;
  set(name: string, options: Pick<VirtualKeyOptions, 'alwaysUv' | 'denyTouch' | 'makeCredUvNotRqd'>): void;
  makeStored(path: string, rpId: string, pin: string | null): Promise<Uint8Array>;
}

export function loadVirtualKeys(): VirtualKeys {
  const path = fido2TestAddonPath();
  const controls = createRequire(import.meta.url)(path) as VirtualControls;
  const fido2 = loadFido2(path);
  if (fido2 === null) throw new Error(`test addon not loadable at ${path}`);
  return {
    fido2,
    create: (name, options = {}) => controls.virtualKey(name, options),
    state: (name) => controls.virtualKeyState(name),
    set: (name, options) => {
      controls.setVirtualKey(name, options);
    },
    makeStored: (path, rpId, pin) =>
      controls.makeResidentCredential(path, rpId, new Uint8Array(16).fill(1), new Uint8Array(32).fill(2), pin),
  };
}
