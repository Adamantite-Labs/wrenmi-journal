export interface Write {
  readonly before: Uint8Array;
  readonly offset: number;
  readonly bytes: Uint8Array;
}

export const tape: { on: boolean; writes: Write[] } = { on: false, writes: [] };

export async function recordingFileModule<T extends { writeAt: (path: string, offset: number, bytes: Uint8Array) => Promise<void> }>(
  real: T,
): Promise<T> {
  const fs = await import('node:fs');
  return {
    ...real,
    writeAt: async (path: string, offset: number, bytes: Uint8Array): Promise<void> => {
      if (tape.on) {
        tape.writes.push({
          before: new Uint8Array(fs.readFileSync(path)),
          offset,
          bytes: Uint8Array.from(bytes),
        });
      }
      await real.writeAt(path, offset, bytes);
    },
  };
}
