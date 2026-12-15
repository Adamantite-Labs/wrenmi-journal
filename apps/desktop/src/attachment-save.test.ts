import { describe, expect, it } from 'vitest';

import { attachmentFileName, attachmentsFolderName, safeBase, uniqueNames } from './attachment-save.js';

describe('a saved file’s name', () => {
  it('keeps the person’s name, with the extension its kind has', () => {
    expect(attachmentFileName('Receipt (March).pdf', 'application/pdf')).toBe('Receipt (March).pdf');
    expect(attachmentFileName('Budget', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('Budget.xlsx');
    expect(attachmentFileName('Beach', 'image/jpeg')).toBe('Beach.jpg');
    expect(attachmentFileName('beach.jpeg', 'image/jpeg')).toBe('beach.jpeg');
    expect(attachmentFileName('Birds', 'audio/mpeg')).toBe('Birds.mp3');
  });

  it('never lets a name contradict what the file is', () => {
    expect(attachmentFileName('invoice.pdf.exe', 'application/pdf')).toBe('invoice.pdf.exe.pdf');
    expect(attachmentFileName('notes.desktop', 'text/plain')).toBe('notes.desktop.txt');
  });

  it('keeps the person’s own extension only for a file of no known kind', () => {
    expect(attachmentFileName('track.gpx', 'application/octet-stream')).toBe('track.gpx');
    expect(attachmentFileName('blob', 'application/octet-stream')).toBe('blob.bin');
  });

  it('is never a path, a hidden file, or empty', () => {
    expect(safeBase('../../etc/passwd', 'x')).toBe('.. .. etc passwd'.replace(/^\.+/, '').trim());
    expect(attachmentFileName('../../etc/passwd', 'text/plain')).not.toMatch(/[/\\]/);
    expect(attachmentFileName('.bashrc', 'text/plain')).toBe('bashrc.txt');
    expect(attachmentFileName('a\u0000b\nc', 'text/plain')).toBe('a b c.txt');
    expect(attachmentFileName('   ', 'application/pdf')).toBe('Attachment.pdf');
    expect(attachmentFileName('x'.repeat(500), 'application/pdf').length).toBeLessThanOrEqual(184);
  });

  it('tells apart two of one name, without regard to case', () => {
    expect(uniqueNames(['Receipt.pdf', 'receipt.pdf', 'Receipt.pdf', 'Other.pdf'])).toEqual([
      'Receipt.pdf',
      'receipt (2).pdf',
      'Receipt (3).pdf',
      'Other.pdf',
    ]);
  });

  it('makes a new folder named after the entry, never one already there', () => {
    const there = new Set(['Trip attachments', 'Trip attachments (2)']);
    expect(attachmentsFolderName('Trip', (name) => there.has(name))).toBe('Trip attachments (3)');
    expect(attachmentsFolderName('a/b', () => false)).toBe('a b attachments');
    expect(attachmentsFolderName('', () => false)).toBe('Entry attachments');
  });
});
