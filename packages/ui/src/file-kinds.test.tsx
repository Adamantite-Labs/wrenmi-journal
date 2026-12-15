// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import { FILE_KIND_ICONS, FileKindIcon, downloadLabel, fileKindOf } from './file-kinds.js';
import { shapesOf, type Pack } from './icons.js';
import fileIconsText from './icons/file-kinds.json?raw';
import phosphorText from './icons/phosphor.json?raw';

describe('a file’s kind', () => {
  it('names the formats people keep, and says *Download* with the kind', () => {
    const cases: [string, string | null, string, string][] = [
      ['application/pdf', null, 'PDF document', 'Download PDF…'],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', null, 'Word document', 'Download document…'],
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', null, 'Excel spreadsheet', 'Download spreadsheet…'],
      ['text/csv', null, 'CSV spreadsheet', 'Download spreadsheet…'],
      ['application/vnd.oasis.opendocument.presentation', null, 'OpenDocument presentation', 'Download presentation…'],
      ['application/zip', null, 'ZIP archive', 'Download archive…'],
      ['image/jpeg', null, 'JPEG image', 'Download image…'],
      ['audio/mpeg', null, 'MP3 audio', 'Download audio…'],
      ['video/quicktime', null, 'QuickTime video', 'Download video…'],
      ['text/plain', null, 'Text file', 'Download text file…'],
    ];
    for (const [type, name, label, menu] of cases) {
      const kind = fileKindOf(type, name);
      expect(kind.label, type).toBe(label);
      expect(downloadLabel(kind), type).toBe(menu);
    }
  });

  it('reads the name’s extension only when the stored type says nothing', () => {
    expect(fileKindOf('application/octet-stream', 'Budget.numbers').label).toBe('Numbers spreadsheet');
    expect(fileKindOf('', 'Talk.KEY').label).toBe('Keynote presentation');
    expect(fileKindOf('text/plain', 'not-really.pdf').label).toBe('Text file');
  });

  it('calls anything it does not know a *file*, and only says *image*, *audio* or *video* when the type does', () => {
    expect(fileKindOf('application/x-unknown', 'thing.xyz')).toMatchObject({ kind: 'file', label: 'File', icon: 'file' });
    expect(downloadLabel(fileKindOf('application/octet-stream', 'no-extension'))).toBe('Download file…');
    expect(fileKindOf('image/x-new-format').label).toBe('Image');
    expect(fileKindOf('audio/x-new-format').label).toBe('Audio file');
  });

  it('keeps a web page and an SVG apart from what is drawn: their own kinds, their own icons', () => {
    expect(fileKindOf('text/html')).toMatchObject({ kind: 'web', icon: 'file-html' });
    expect(fileKindOf('image/svg+xml')).toMatchObject({ label: 'SVG image', icon: 'file-svg' });
  });

  it('draws icons taken unchanged from the bundled Phosphor pack, from plain shapes only', () => {
    const subset = JSON.parse(fileIconsText) as Pack;
    const phosphor = JSON.parse(phosphorText) as Pack;
    expect(subset.viewBox).toBe(phosphor.viewBox);
    for (const name of FILE_KIND_ICONS) {
      expect(subset.icons[name], name).toEqual(phosphor.icons[name]);
      expect(shapesOf(subset.icons[name]!.s), name).not.toBeNull();
    }
    const { container } = render(<FileKindIcon icon="file-xls" />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelectorAll('svg *').length).toBeGreaterThan(0);
  });
});
