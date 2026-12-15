// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';

import { DOCUMENT_MARKS, DOCUMENT_NODES } from '@wrenmi/api-contract';

import fixture from '../../../fixtures/markdown/kitchen-sink.json' with { type: 'json' };

import { App } from './App.js';
import { AttachmentImage } from './AttachmentImage.js';
import { AttachmentAudio } from './AttachmentAudio.js';
import { AttachmentFile } from './AttachmentFile.js';
import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { EntryEmbed } from './entry-embed.js';
import { WrenmiLink } from './entry-link.js';
import { WebPicture } from './web-picture.js';
import { fakeBackend } from './fake-backend.js';

afterEach(cleanup);

function bodyXml(base64: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  return doc.getXmlFragment('body').toJSON();
}

describe('the editor’s schema', () => {
  const schema = getSchema([
    StarterKit.configure({ undoRedo: false }),
    ...DIALECT_EXTENSIONS,
    AttachmentImage,
    AttachmentAudio,
    AttachmentFile,
    WrenmiLink,
    EntryEmbed,
    WebPicture,
  ]);

  it('has every node the converter writes, holding what the converter puts in it', () => {
    for (const [name, content] of Object.entries(DOCUMENT_NODES)) {
      const type = schema.nodes[name];
      expect(type, name).toBeDefined();
      expect(type?.spec.content ?? '', name).toBe(content);
    }
  });

  it('has every mark the converter writes', () => {
    for (const name of DOCUMENT_MARKS) expect(schema.marks[name], name).toBeDefined();
  });
});

describe('an entry the converter wrote', () => {
  async function open() {
    const backend = fakeBackend();
    backend.seed({ docId: 'c'.repeat(32), title: 'Kitchen sink', bodyState: fixture.state });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await user.click(await screen.findByText('Kitchen sink'));
    await screen.findByRole('textbox', { name: 'Entry text' });
    return backend;
  }

  it('opens without the editor deleting any of it', async () => {
    const backend = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('textbox', { name: 'Entry text' }));
    await user.keyboard('Z');
    await waitFor(() => expect(bodyXml(backend.row('c'.repeat(32))?.bodyState ?? '')).toContain('Z'), { timeout: 5_000 });
    const stored = bodyXml(backend.row('c'.repeat(32))?.bodyState ?? '')
      .replace('Z', '')
      .replace(/ anchor="[0-9a-f]{12}"/g, '')
      .replace(/<paragraph><\/paragraph>$/, '');
    expect(stored).toBe(bodyXml(fixture.state));
  });

  it('shows each construct as itself', async () => {
    await open();
    const body = document.querySelector('.editor-body .ProseMirror') as HTMLElement;
    await waitFor(() => expect(body.querySelector('table')).not.toBeNull());
    expect(body.querySelectorAll('th')).toHaveLength(2);
    expect(body.querySelector('td[data-align="right"]')).not.toBeNull();
    expect(body.querySelectorAll('ul[data-type="taskList"] input[type="checkbox"]')).toHaveLength(2);
    expect(body.querySelector('aside.callout[data-callout="warning"]')?.getAttribute('data-label')).toBe('Careful');
    expect(body.querySelector('mark')?.textContent).toBe('highlighted');
    expect(body.querySelector('u')?.textContent).toBe('underlined');
    expect(body.querySelector('.entry-link.wiki .entry-link-label')?.textContent).toBe('the trip');
    expect(body.querySelector('.entry-embed')?.getAttribute('data-doc-id')).toBe('fedcba9876543210fedcba9876543210');
    const kept = Object.values(fixture.report.kept).reduce((sum, n) => sum + n, 0);
    expect(body.querySelectorAll('pre.kept')).toHaveLength(kept);
  });

  it('shows a kept block’s HTML as text, and never as markup', async () => {
    await open();
    const body = document.querySelector('.editor-body .ProseMirror') as HTMLElement;
    const kept = await waitFor(() => {
      const found = body.querySelector('pre.kept[data-kept="html"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(kept.textContent).toContain('<img src="https://tracker.example/pixel.gif" onerror="alert(1)">');
    expect(document.querySelector('img[src*="tracker.example"]')).toBeNull();
    expect(body.querySelector('div.clip')).toBeNull();
  });
});
