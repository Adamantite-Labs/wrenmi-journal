import { describe, expect, it } from 'vitest';

import { allowedWhileReading, readingGuard } from './reading-guard.js';
import type { Transport } from './transport.js';

describe('what reading mode lets through', () => {
  it('lets reading, exporting, locking and settings through', () => {
    expect(allowedWhileReading('GET', '/entries/abc')).toBe(true);
    expect(allowedWhileReading('POST', '/vault/export', {})).toBe(true);
    expect(allowedWhileReading('POST', '/vault/lock')).toBe(true);
    expect(allowedWhileReading('PATCH', '/settings', { theme: 'dusk' })).toBe(true);
    expect(allowedWhileReading('POST', '/api/v1/vault/verify')).toBe(true);
    expect(allowedWhileReading('PATCH', '/pins/groups/g1', { open: false })).toBe(true);
  });

  it('refuses every change to an entry, a notebook, a tag, a file or a bookmark', () => {
    for (const [method, path, body] of [
      ['PATCH', '/entries/abc', { title: 'x' }],
      ['PUT', '/entries/abc/notebook', { notebookId: 'n' }],
      ['DELETE', '/entries/abc'],
      ['POST', '/entries', {}],
      ['POST', '/entries/abc/versions/v1/restore'],
      ['DELETE', '/entries/abc/versions?all=true'],
      ['POST', '/notebooks/n/place', {}],
      ['POST', '/entries/tags/rename', {}],
      ['PUT', '/attachments/b/name', { name: 'x' }],
      ['POST', '/attachments/replace', {}],
      ['POST', '/trash/empty', {}],
      ['PATCH', '/pins/groups/g1', { name: 'Renamed' }],
      ['POST', '/vault/import', {}],
    ] as const) {
      expect(allowedWhileReading(method, path, body), `${method} ${path}`).toBe(false);
    }
  });

  it('answers a refused request itself, says so, and passes everything once reading ends', async () => {
    const sent: string[] = [];
    const backend: Transport = {
      request: (method, path) => {
        sent.push(`${method} ${path}`);
        return Promise.resolve({ status: 200, body: {} });
      },
    };
    let reading = true;
    let told = 0;
    const guarded = readingGuard(backend, () => reading, () => (told += 1));

    expect((await guarded.request('DELETE', '/entries/abc')).status).toBe(423);
    expect((await guarded.request('GET', '/entries')).status).toBe(200);
    expect(sent).toEqual(['GET /entries']);
    expect(told).toBe(1);

    reading = false;
    expect((await guarded.request('DELETE', '/entries/abc')).status).toBe(200);
    expect(sent).toEqual(['GET /entries', 'DELETE /entries/abc']);
  });
});
