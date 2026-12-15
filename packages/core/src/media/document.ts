export function isPdf(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= end; i += 1) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export function documentMediaTypeOf(bytes: Uint8Array, declared: string): string {
  if (isPdf(bytes)) return 'application/pdf';
  return declared.toLowerCase() === 'application/pdf' ? 'application/octet-stream' : declared;
}
