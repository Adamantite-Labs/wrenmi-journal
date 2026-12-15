import { describe, expect, it } from 'vitest';

import { checkForUpdate, isNewer, isUpdateAddress, versionOf } from './update-check.js';

const REPO = 'someone/journal';
const PAGE = 'https://github.com/someone/journal/releases/latest';

function answering(body: string, init: ResponseInit = {}, url = '') {
  const asked: { url: string; init: RequestInit }[] = [];
  return {
    asked,
    fetch: (to: string, request: RequestInit) => {
      asked.push({ url: to, init: request });
      const response = new Response(body, init);
      Object.defineProperty(response, 'url', { value: url });
      return Promise.resolve(response);
    },
  };
}
const release = (tag: unknown, more: object = {}) => JSON.stringify({ tag_name: tag, ...more });

describe('check for updates', () => {
  it('asks GitHub once, for the latest release, with nothing of the person in it', async () => {
    const web = answering(release('v1.0.0'));
    expect(await checkForUpdate(REPO, '1.0.0', web.fetch)).toEqual({ outcome: 'latest', current: '1.0.0' });
    expect(web.asked.map((a) => a.url)).toEqual(['https://api.github.com/repos/someone/journal/releases/latest']);
    expect(web.asked[0]?.init).toMatchObject({ method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    expect(web.asked[0]?.init.headers).toEqual({ Accept: 'application/vnd.github+json' });
    expect(web.asked[0]?.init.body).toBeUndefined();
  });

  it('compares versions as numbers', () => {
    const newer = (a: string, b: string) => isNewer(versionOf(a)!, versionOf(b)!);
    expect(newer('1.0.10', '1.0.9')).toBe(true);
    expect(newer('1.0.0', '0.9.9')).toBe(true);
    expect(newer('1.0.0', '1.0.0')).toBe(false);
    expect(newer('0.9.9', '1.0.0')).toBe(false);
  });

  it('says which version is out, and never offers an older one', async () => {
    expect(await checkForUpdate(REPO, '0.9.9', answering(release('v1.0.0')).fetch)).toEqual({ outcome: 'newer', current: '0.9.9', latest: '1.0.0', page: PAGE });
    expect(await checkForUpdate(REPO, '1.1.0', answering(release('v1.0.0')).fetch)).toEqual({ outcome: 'latest', current: '1.1.0' });
  });

  it('takes no address and no words from the reply', async () => {
    const web = answering(release('v2.0.0', { html_url: 'https://evil.example/', name: 'Pay here', body: 'https://evil.example/' }));
    const reply = await checkForUpdate(REPO, '1.0.0', web.fetch);
    expect(reply).toEqual({ outcome: 'newer', current: '1.0.0', latest: '2.0.0', page: PAGE });
    for (const tag of ['2.0.0 call this number', 'v2.0', '2.0.0-beta', '<b>2.0.0</b>', '999999.0.0', '2.0.0\n', 2, null, undefined]) {
      expect((await checkForUpdate(REPO, '1.0.0', answering(release(tag)).fetch)).outcome, String(tag)).toBe('failed');
    }
  });

  it('could not check: an error, not JSON, too large, another site, no network', async () => {
    const failed = { outcome: 'failed', current: '1.0.0', page: PAGE };
    const good = release('v2.0.0');
    for (const web of [
      answering(good, { status: 404 }),
      answering(good, { status: 403 }),
      answering('<html>'),
      answering('null'),
      answering(release('v2.0.0', { body: 'x'.repeat(1024 * 1024) })),
      answering(good, {}, 'https://elsewhere.example/'),
    ]) {
      expect(await checkForUpdate(REPO, '1.0.0', web.fetch)).toEqual(failed);
    }
    expect(await checkForUpdate(REPO, '1.0.0', () => Promise.reject(new Error('offline')))).toEqual(failed);
  });

  it('asks nobody without a repository', async () => {
    for (const repository of [null, '', 'someone', '../x/y', 'a/b?c']) {
      const web = answering(release('v2.0.0'));
      expect(await checkForUpdate(repository, '1.0.0', web.fetch)).toEqual({ outcome: 'failed', current: '1.0.0' });
      expect(web.asked).toEqual([]);
    }
  });

  it('lets the update session reach GitHub\'s API and nothing else', () => {
    expect(isUpdateAddress('https://api.github.com/repositories/1/releases/latest')).toBe(true);
    for (const url of ['http://api.github.com/', 'https://github.com/', 'https://api.github.com.evil.example/', 'https://api.github.com:444/', 'nonsense']) {
      expect(isUpdateAddress(url), url).toBe(false);
    }
  });
});
