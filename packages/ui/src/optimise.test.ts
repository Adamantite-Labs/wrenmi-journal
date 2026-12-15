import { describe, expect, it } from 'vitest';

import { optimiseImage, targetSize } from './optimise.js';

describe('the size an image is re-encoded at', () => {
  it('leaves an image already inside the bound alone', () => {
    expect(targetSize(1200, 800, 2048)).toEqual({ width: 1200, height: 800 });
  });

  it('never upscales', () => {
    expect(targetSize(640, 480, 4000)).toEqual({ width: 640, height: 480 });
  });

  it('scales the longest edge, whichever it is, keeping the shape', () => {
    expect(targetSize(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
    expect(targetSize(3000, 4000, 2000)).toEqual({ width: 1500, height: 2000 });
  });

  it('never rounds an edge to zero', () => {
    expect(targetSize(4000, 3, 1600)).toEqual({ width: 1600, height: 1 });
  });

  it('treats 0 as "do not resize"', () => {
    expect(targetSize(6000, 4000, 0)).toEqual({ width: 6000, height: 4000 });
  });
});

describe('when the platform cannot re-encode', () => {
  it('says so rather than pretending, so the file is stored as it arrived', async () => {
    const result = await optimiseImage(new Blob([new Uint8Array([1, 2, 3])]), {
      quality: 0.8,
      maxEdge: 2048,
    });
    expect(result).toBe('unreadable-format');
  });
});
