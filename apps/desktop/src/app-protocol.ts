import { readFile } from 'node:fs/promises';
import { join, normalize, resolve, sep } from 'node:path';

const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);

function contentTypeOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return (dot === -1 ? undefined : CONTENT_TYPES.get(path.slice(dot).toLowerCase()))
    ?? 'application/octet-stream';
}

export function resolveBundlePath(root: string, requestPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;

  const relative = decoded.replace(/^\/+/, '');
  const target = resolve(root, normalize(relative === '' ? 'index.html' : relative));

  const base = resolve(root);
  if (target !== base && !target.startsWith(base + sep)) return null;
  return target;
}

export function bundleHandler(root: string, onMiss: (path: string, why: string) => void = () => undefined) {
  return async (request: { url: string }): Promise<Response> => {
    let path: string;
    try {
      path = new URL(request.url).pathname;
    } catch {
      return new Response('bad request', { status: 400 });
    }

    const file = resolveBundlePath(root, path);
    if (file === null) {
      onMiss(path, 'outside the bundle');
      return new Response('not found', { status: 404 });
    }

    try {
      const bytes = await readFile(file);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'content-type': contentTypeOf(file),
          'x-content-type-options': 'nosniff',
        },
      });
    } catch {
      try {
        const fallback = await readFile(join(resolve(root), 'index.html'));
        return new Response(new Uint8Array(fallback), {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' },
        });
      } catch (error) {
        onMiss(path, (error as NodeJS.ErrnoException).code ?? String(error));
        return new Response('not found', { status: 404 });
      }
    }
  };
}
