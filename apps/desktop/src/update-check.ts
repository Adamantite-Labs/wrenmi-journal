import { fetchBounded, type PictureFetch } from './web-pictures.js';

export const RELEASE_REPOSITORY: string | null = 'Adamantite-Labs/wrenmi-journal';

export const UPDATE_ORIGIN = 'https://api.github.com';

const UPDATE_TIMEOUT_MS = 15_000;
const UPDATE_MAX_BYTES = 1024 * 1024;

export type UpdateReply = {
  readonly outcome: 'latest' | 'newer' | 'failed';
  readonly current: string;
  readonly latest?: string;
  // Never from the reply.
  readonly page?: string;
};

type Version = readonly [number, number, number];

export function versionOf(text: unknown): Version | null {
  const m = typeof text === 'string' ? /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(text) : null;
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isNewer(a: Version, b: Version): boolean {
  for (const i of [0, 1, 2] as const) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export function isUpdateAddress(url: string): boolean {
  try {
    return new URL(url).origin === UPDATE_ORIGIN;
  } catch {
    return false;
  }
}

export function releasePage(repository: string | null): string | undefined {
  return repository !== null && /^[\w.-]+\/[\w.-]+$/.test(repository)
    ? `https://github.com/${repository}/releases/latest`
    : undefined;
}

export async function checkForUpdate(repository: string | null, current: string, fetch: PictureFetch): Promise<UpdateReply> {
  const page = releasePage(repository);
  if (repository === null || page === undefined) return { outcome: 'failed', current };
  const failed: UpdateReply = { outcome: 'failed', current, page };
  const got = await fetchBounded(`${UPDATE_ORIGIN}/repos/${repository}/releases/latest`, fetch, {
    timeoutMs: UPDATE_TIMEOUT_MS,
    maxBytes: UPDATE_MAX_BYTES,
    accept: 'application/vnd.github+json',
  });
  if (!got.ok || !isUpdateAddress(got.url)) return failed;
  let tag: unknown;
  try {
    tag = (JSON.parse(new TextDecoder().decode(got.bytes)) as { tag_name?: unknown } | null)?.tag_name;
  } catch {
    return failed;
  }
  const latest = versionOf(tag);
  const mine = versionOf(current);
  if (latest === null || mine === null) return failed;
  return isNewer(latest, mine) ? { outcome: 'newer', current, latest: latest.join('.'), page } : { outcome: 'latest', current };
}
