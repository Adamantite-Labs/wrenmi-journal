export type NotOptimisedReason =
  | 'chose-original'
  | 'kept-metadata'
  | 'unreadable-format'
  | 'not-smaller';

export interface Optimised {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
}

export interface OptimiseSettings {
  readonly quality: number;
  readonly maxEdge: number;
}

export function targetSize(
  width: number,
  height: number,
  maxEdge: number,
): { readonly width: number; readonly height: number } {
  const longest = Math.max(width, height);
  if (maxEdge <= 0 || longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function canOptimise(): boolean {
  return (
    typeof createImageBitmap === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof OffscreenCanvas.prototype.convertToBlob === 'function'
  );
}

export async function optimiseImage(
  file: Blob,
  settings: OptimiseSettings,
): Promise<Optimised | NotOptimisedReason> {
  if (!canOptimise()) return 'unreadable-format';

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return 'unreadable-format';
  }

  try {
    const { width, height } = targetSize(bitmap.width, bitmap.height, settings.maxEdge);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (context === null) return 'unreadable-format';
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: settings.quality });
    if (blob.size >= file.size) return 'not-smaller';
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mediaType: 'image/webp',
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}
