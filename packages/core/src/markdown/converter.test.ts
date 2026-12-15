import { describe, expect, it } from 'vitest';

import * as Y from 'yjs';

import { bodyFragment, documentFrom, encodeState, newDocument } from '../crdt/document.js';

import {
  markdownToState,
  nodesEqual,
  parseMarkdown,
  serializeMarkdown,
  skeleton,
  stateToMarkdown,
  type Block,
  type Doc,
  type InlineNode,
  type Mark,
} from './index.js';
import { readFragment } from './yjs.js';

const BLOB = '0123456789abcdef0123456789abcdef';
const DOC = 'fedcba9876543210fedcba9876543210';

function roundTrip(md: string): string {
  return serializeMarkdown(parseMarkdown(md).doc);
}

function blocks(md: string): readonly Block[] {
  return parseMarkdown(md).doc.content;
}

function only(md: string): Block {
  const content = blocks(md);
  expect(content).toHaveLength(1);
  return content[0] as Block;
}

function inline(md: string): readonly InlineNode[] {
  const block = only(md);
  if (block.type !== 'paragraph') throw new Error(`expected a paragraph, got ${block.type}`);
  return block.content;
}

function docRoundTrip(doc: Doc): Doc {
  return parseMarkdown(serializeMarkdown(doc)).doc;
}

describe('canonical notes come back byte for byte', () => {
  const canonical: Record<string, string> = {
    'a paragraph': 'Just words.\n',
    'line breaks inside a paragraph': 'First line\nsecond line\nthird\n',
    'two paragraphs': 'One.\n\nTwo.\n',
    'headings at every level': '# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n',
    emphasis: 'Some **bold**, *italic*, ~~struck~~, ==highlighted== and <u>underlined</u> text.\n',
    'nested emphasis': '***both*** and **bold with *italic* inside**\n',
    'inline code': 'Run `npm test` or ``a `tick` inside``.\n',
    links: 'See [the site](https://example.com) and [a titled one](https://example.com/a "Title").\n',
    autolinks: 'Go to <https://example.com> or write to <someone@example.com>.\n',
    'a picture in the application': `Before ![a cat](wrenmi:${BLOB}) after.\n`,
    'a sized picture': `![a cat|320](wrenmi:${BLOB})\n`,
    'a link to an entry': `See <wrenmi:entry/${DOC}>.\n`,
    'wiki links': 'See [[Trip to Rome]], [[Trip to Rome#Day 2]] and [[Trip to Rome|the trip]].\n',
    'a bullet list': '- one\n- two\n- three\n',
    'an ordered list': '1. one\n2. two\n3. three\n',
    'an ordered list from five': '5. five\n6. six\n',
    'a nested list': '- one\n  - one point one\n  - one point two\n- two\n',
    'a task list': '- [ ] to do\n- [x] done\n',
    'a loose list': '- one\n\n  more about one\n\n- two\n',
    'a quote': '> Quoted\n> over two lines\n',
    'a quote of two paragraphs': '> One\n>\n> Two\n',
    'a callout': '> [!note] A title\n> The body.\n',
    'a folded callout with no title': '> [!warning]-\n> Careful.\n',
    'a fenced code block': '```js\nconst a = 1;\n\nconsole.log(a);\n```\n',
    'a code block with a fence inside': '````\n```\nnested\n```\n````\n',
    'a rule': 'Above\n\n---\n\nBelow\n',
    'a table': '| Name | Count |\n| :--- | ---: |\n| apples | 3 |\n| pears | 10 |\n',
    'a table with a break and a pipe': '| a | b |\n| --- | --- |\n| one<br>two | x \\| y |\n',
    'an empty table, as the editor adds one': '| | |\n| --- | --- |\n| | |\n',
    'a table that is only its header': '| a |\n| --- |\n',
    'empty paragraphs between blocks': 'One.\n\n\n\nTwo.\n',
    'escaped markup': '\\*not emphasis\\*\n\\# not a heading\n1\\. not a list\n',
    'literal characters left alone': '2 * 3 = 6, snake_case, a ~ b, x == y, [brackets] and C:\\path\n',
    'a two-list sequence': '- one\n- two\n\n* three\n',
  };
  for (const [name, md] of Object.entries(canonical)) {
    it(name, () => {
      expect(roundTrip(md)).toBe(md);
      expect(parseMarkdown(md).report.kept).toEqual({});
    });
  }
});

describe('the listed normalisations, and nothing else', () => {
  const normalised: [string, string, string][] = [
    ['CRLF line endings', 'a\r\nb\r\n', 'a\nb\n'],
    ['trailing spaces', 'a  \nb   \n', 'a\nb\n'],
    ['bullet markers', '* one\n+ two\n', '- one\n\n* two\n'],
    ['ordered delimiters', '1) one\n2) two\n', '1. one\n2. two\n'],
    ['renumbering', '1. one\n1. two\n1. three\n', '1. one\n2. two\n3. three\n'],
    ['underscore emphasis', '_italic_ and __bold__\n', '*italic* and **bold**\n'],
    ['setext headings', 'Title\n=====\n\nSub\n---\n', '# Title\n\n## Sub\n'],
    ['closing hashes', '## Heading ##\n', '## Heading\n'],
    ['other rules', 'a\n\n***\n\n___\n\n- - -\n', 'a\n\n---\n\n---\n\n---\n'],
    ['a rule that opens a note', '---\n\nNot front matter.\n', '***\n\nNot front matter.\n'],
    ['tilde fences', '~~~\ncode\n~~~\n', '```\ncode\n```\n'],
    ['a blank line between blocks', '# Heading\nText\n', '# Heading\n\nText\n'],
    ['list indentation', '- one\n    - nested\n', '- one\n  - nested\n'],
    ['tabs in indentation', '- one\n\t- nested\n', '- one\n  - nested\n'],
    ['an unneeded escape', 'a \\* b\n', 'a * b\n'],
    ['a link whose text is its address', '[https://a.example](https://a.example)\n', '<https://a.example>\n'],
    ['an uppercase task box', '- [X] done\n', '- [x] done\n'],
    ['table padding', '|a|b|\n|-|:-:|\n|1|2|\n', '| a | b |\n| --- | :---: |\n| 1 | 2 |\n'],
    ['backslash and two-space breaks', 'a\\\nb  \nc\n', 'a\nb\nc\n'],
    ['a lazy quote line', '> one\ntwo\n', '> one\n> two\n'],
    ['HTML emphasis', '<b>b</b> <strong>s</strong> <i>i</i> <em>e</em> <s>s</s> <del>d</del> <mark>m</mark>\n', '**b** **s** *i* *e* ~~s~~ ~~d~~ ==m==\n'],
    ['Joplin’s underline', 'A <ins>**fresh** cut</ins> and <ins>more</ins>.\n', 'A <u>**fresh** cut</u> and <u>more</u>.\n'],
    ['an unclosed fence', '```\ncode\n', '```\ncode\n```\n'],
    ['blank lines at the end', 'text\n\n\n', 'text\n'],
  ];
  for (const [name, input, output] of normalised) {
    it(name, () => {
      expect(roundTrip(input)).toBe(output);
      expect(skeleton(output)).toBe(skeleton(input.replace(/\r/g, '')));
      expect(parseMarkdown(input).report.kept).toEqual({});
      expect(roundTrip(output)).toBe(output);
    });
  }
});

describe('what the dialect does not have is kept exactly as written', () => {
  const cases: [string, string, string][] = [
    ['raw HTML in a paragraph', 'Some <span style="color:red">red</span> text', 'html'],
    ['an HTML block', '<div>\n<p>hello</p>\n</div>', 'html'],
    ['an HTML comment', '<!-- hidden -->', 'html'],
    ['an entity', 'Fish &amp; chips', 'html'],
    ['an emphasis tag with attributes', 'A <b class="x">bold</b> word', 'html'],
    ['an emphasis tag never closed', 'A <b>bold word', 'html'],
    ['emphasis tags closed by the wrong name', 'A <b>bold</strong> word', 'html'],
    ['display maths inside a sentence', 'Euler: $$e^{i\\pi} + 1 = 0$$ here', 'math'],
    ['a fenced formula', '```math\n\\int_0^1 x\\,dx\n```', 'math'],
    ['display maths that never closes', '$$\n\\int_0^1 x\\,dx', 'math'],
    ['a footnote reference', 'A claim.[^1]', 'footnote'],
    ['a footnote definition', '[^1]: The source.', 'footnote'],
    ['a reference link', 'See [the site][site].', 'reference'],
    ['a reference definition', '[site]: https://example.com', 'reference'],
    ['a Dataview query', '```dataview\nTABLE file.mtime FROM #journal\n```', 'plugin'],
    ['a comment', '%% a private aside %%', 'comment'],
    ['a picture at a web address, with a width', '![logo|200](https://example.com/logo.png)', 'image'],
    ['an embed nobody resolved', '![[photo.png]]', 'image'],
    ['a javascript link', '[click](javascript:alert(1))', 'link'],
    ['a relative link', '[other note](Other%20Note.md)', 'link'],
    ['a ragged table', '| a | b |\n| --- | --- |\n| 1 |', 'table'],
    ['a list mixing tasks and items', '- [ ] task\n- item', 'list'],
    ['an item that opens with a heading', '- # heading', 'list'],
    ['an indented code block', '    indented code', 'other'],
  ];
  for (const [name, md, reason] of cases) {
    it(name, () => {
      const { doc, report } = parseMarkdown(`${md}\n`);
      expect(doc.content).toEqual([{ type: 'keptAsWritten', attrs: { reason }, text: md }]);
      expect(report.kept).toEqual({ [reason]: 1 });
      expect(roundTrip(`${md}\n`)).toBe(`${md}\n`);
    });
  }

  it('keeps only the block that needed keeping', () => {
    const md = 'Before.\n\nPress <kbd>Ctrl</kbd>.\n\nAfter.\n';
    const content = blocks(md);
    expect(content.map((b) => b.type)).toEqual(['paragraph', 'keptAsWritten', 'paragraph']);
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps an inner block inside a converted list', () => {
    const md = '- one\n\n- two\n\n  <div>Ctrl</div>\n';
    const list = only(md);
    expect(list.type).toBe('bulletList');
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps the whole list when an item cannot open with text', () => {
    const md = '- one\n- two with <kbd>Ctrl</kbd>\n';
    expect(only(md)).toEqual({ type: 'keptAsWritten', attrs: { reason: 'list' }, text: md.trimEnd() });
  });

  it('never fetches: a web picture is held by its address, even with a resolver for local ones', () => {
    const asked: string[] = [];
    const { doc, report } = parseMarkdown('![x](https://tracker.example/p.gif)\n', {
      resolveImage: (src) => {
        asked.push(src);
        return null;
      },
    });
    expect(new Set(asked)).toEqual(new Set(['https://tracker.example/p.gif']));
    expect(report.kept).toEqual({});
    expect(doc.content).toEqual([
      {
        type: 'paragraph',
        content: [{ type: 'webPicture', attrs: { src: 'https://tracker.example/p.gif', alt: 'x' } }],
      },
    ]);
    expect(roundTrip('![x](https://tracker.example/p.gif)\n')).toBe('![x](https://tracker.example/p.gif)\n');
  });

  it('keeps where a picture came from as its title, both ways', () => {
    const stored = `![bridge](wrenmi:${'a'.repeat(32)} "https://www.theguardian.com/books/x")\n`;
    expect(only(stored)).toEqual({
      type: 'paragraph',
      content: [
        { type: 'attachmentImage', attrs: { blobId: 'a'.repeat(32), alt: 'bridge', width: null, source: 'https://www.theguardian.com/books/x' } },
      ],
    });
    expect(roundTrip(stored)).toBe(stored);
    const addressed = '![bridge](https://i.guim.co.uk/b.jpg "https://www.theguardian.com/books/x")\n';
    expect(only(addressed)).toEqual({
      type: 'paragraph',
      content: [
        { type: 'webPicture', attrs: { src: 'https://i.guim.co.uk/b.jpg', alt: 'bridge', page: 'https://www.theguardian.com/books/x' } },
      ],
    });
    expect(roundTrip(addressed)).toBe(addressed);
    expect(parseMarkdown(`![x](wrenmi:${'a'.repeat(32)} "a caption")\n`).report.kept).toEqual({ image: 1 });
  });

  it('holds only http and https pictures by address', () => {
    expect(parseMarkdown('![x](ftp://example.com/p.gif)\n').report.kept).toEqual({ image: 1 });
    expect(parseMarkdown('![x](data:image/png;base64,AAAA)\n').report.kept).toEqual({ image: 1 });
  });

  it('markup the reader takes as text is escaped on the way out, not dropped', () => {
    const md = '**a [b** c](https://example.com)\n';
    expect(roundTrip(md)).toBe('\\*\\*a [b\\*\\* c](https://example.com)\n');
    expect(skeleton(roundTrip(md))).toBe(skeleton(md));
  });
});

describe('emphasis follows CommonMark', () => {
  it('reads intraword underscores as text', () => {
    expect(inline('snake_case_name')).toEqual([{ type: 'text', text: 'snake_case_name' }]);
  });
  it('reads intraword asterisks as emphasis', () => {
    expect(inline('un*frigging*believable')).toEqual([
      { type: 'text', text: 'un' },
      { type: 'text', text: 'frigging', marks: [{ type: 'italic' }] },
      { type: 'text', text: 'believable' },
    ]);
  });
  it('applies the rule of three', () => {
    expect(inline('*foo**bar**baz*')).toEqual([
      { type: 'text', text: 'foo', marks: [{ type: 'italic' }] },
      { type: 'text', text: 'bar', marks: [{ type: 'bold' }, { type: 'italic' }] },
      { type: 'text', text: 'baz', marks: [{ type: 'italic' }] },
    ]);
  });
  it('leaves an unmatched delimiter as text', () => {
    expect(inline('**not closed')).toEqual([{ type: 'text', text: '**not closed' }]);
  });
  it('does not open emphasis before a space', () => {
    expect(inline('a * b * c')).toEqual([{ type: 'text', text: 'a * b * c' }]);
  });
  it('writes adjacent bold and italic so they read back', () => {
    const doc: Doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'b', marks: [{ type: 'italic' }] },
          ],
        },
      ],
    };
    expect(nodesEqual(docRoundTrip(doc), doc)).toBe(true);
  });
});

describe('emphasis Markdown cannot spell is written as HTML, not changed', () => {
  const doc = (...content: InlineNode[]): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content }] });
  it('bold that opens between a letter and a bracket', () => {
    const d = doc({ type: 'text', text: '3' }, { type: 'text', text: '(y)', marks: [{ type: 'bold' }] });
    expect(serializeMarkdown(d)).toBe('3<b>(y)</b>\n');
    expect(nodesEqual(docRoundTrip(d), d)).toBe(true);
  });
  it('bold code with a letter after it', () => {
    const d = doc({ type: 'text', text: 'x', marks: [{ type: 'bold' }, { type: 'code' }] }, { type: 'text', text: 'y' });
    expect(serializeMarkdown(d)).toBe('<b>`x`</b>y\n');
    expect(nodesEqual(docRoundTrip(d), d)).toBe(true);
  });
  it('bold that runs into a link closes at its edge and opens inside it', () => {
    const link: Mark = { type: 'link', attrs: { href: 'https://x.example', title: null } };
    const d = doc(
      { type: 'text', text: '1.', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'snake', marks: [link, { type: 'bold' }] },
      { type: 'text', text: '2' },
    );
    expect(serializeMarkdown(d)).toBe('**1.**[**snake**](https://x.example)2\n');
    expect(nodesEqual(docRoundTrip(d), d)).toBe(true);
  });
  it('uses Markdown wherever Markdown can say it', () => {
    const d = doc({ type: 'text', text: 'a' }, { type: 'text', text: 'b', marks: [{ type: 'bold' }] }, { type: 'text', text: 'c' });
    expect(serializeMarkdown(d)).toBe('a**b**c\n');
  });
});

describe('the end of an entry', () => {
  it('writes no empty paragraphs after the last block: the editor keeps one there to type on', () => {
    const doc: Doc = {
      type: 'doc',
      content: [{ type: 'horizontalRule' }, { type: 'paragraph', content: [] }, { type: 'paragraph', content: [{ type: 'hardBreak' }] }],
    };
    expect(serializeMarkdown(doc)).toBe('***\n');
  });
});

describe('an entry link with words of its own', () => {
  const id = 'fedcba9876543210fedcba9876543210';

  it('reads `[words](wrenmi:entry/<id>)` as a link that shows those words, and writes it back', () => {
    const { doc } = parseMarkdown(`See [the trip](wrenmi:entry/${id}) soon.`);
    const link = (doc.content[0] as unknown as { content: InlineNode[] }).content.find((n) => n.type === 'wrenmiLink');
    expect(link).toEqual({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: id, label: 'the trip' } });
    expect(serializeMarkdown(doc)).toBe(`See [the trip](wrenmi:entry/${id}) soon.\n`);
  });

  it('writes Obsidian’s `[[Title|words]]` in an export, and `[[Title]]` for a link without words', () => {
    const { doc } = parseMarkdown(`[the trip](wrenmi:entry/${id}) and <wrenmi:entry/${id}>`);
    expect(serializeMarkdown(doc, { linkTitle: () => 'Trip to Rome' })).toBe('[[Trip to Rome|the trip]] and [[Trip to Rome]]\n');
  });

  it('keeps a link with a title, or empty words, as written', () => {
    expect(parseMarkdown(`[x](wrenmi:entry/${id} "t")`).report.kept).toEqual({ link: 1 });
    expect(parseMarkdown(`[ ](wrenmi:entry/${id})`).report.kept).toEqual({ link: 1 });
  });
});

describe('a single newline is a line break', () => {
  it('reads one as a hard break, as Obsidian, Day One and Joplin do', () => {
    expect(inline('one\ntwo')).toEqual([{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }]);
  });
  it('writes two breaks in a row with a backslash line, so the paragraph does not end', () => {
    const doc: Doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] }],
    };
    expect(serializeMarkdown(doc)).toBe('a\n\\\nb\n');
    expect(nodesEqual(docRoundTrip(doc), doc)).toBe(true);
  });
  it('writes a break in a heading or a cell as <br>', () => {
    const doc: Doc = {
      type: 'doc',
      content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] }],
    };
    expect(serializeMarkdown(doc)).toBe('## a<br>b\n');
    expect(nodesEqual(docRoundTrip(doc), doc)).toBe(true);
  });
});

describe('documents the editor makes come back from Markdown identical', () => {
  const text = (t: string, ...marks: Mark[]): InlineNode =>
    marks.length === 0 ? { type: 'text', text: t } : { type: 'text', text: t, marks };
  const docs: Record<string, Doc> = {
    'text that looks like Markdown': {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [text('# not a heading')] },
        { type: 'paragraph', content: [text('- not a list')] },
        { type: 'paragraph', content: [text('1. not a list either')] },
        { type: 'paragraph', content: [text('> not a quote')] },
        { type: 'paragraph', content: [text('*not* **emphasis** `code` [x](y) <b> &amp; $x$ %% [^1] [[w]] ==h== ~~s~~')] },
        { type: 'paragraph', content: [text('---')] },
        { type: 'paragraph', content: [text('```')] },
        { type: 'paragraph', content: [text('| a | b |')] },
        { type: 'paragraph', content: [text('a\\'), { type: 'hardBreak' }, text('b')] },
      ],
    },
    'code that contains backticks': {
      type: 'doc',
      content: [{ type: 'paragraph', content: [text('a `b` c', { type: 'code' })] }],
    },
    'an empty document': { type: 'doc', content: [] },

    'empty paragraphs before the first block': {
      type: 'doc',
      content: [{ type: 'paragraph', content: [] }, { type: 'paragraph', content: [] }, { type: 'paragraph', content: [text('x')] }],
    },
    'a code block that ends in a blank line': {
      type: 'doc',
      content: [{ type: 'codeBlock', attrs: { language: 'py' }, text: 'x = 1\n' }],
    },
    'a heading ending in hashes': {
      type: 'doc',
      content: [{ type: 'heading', attrs: { level: 1 }, content: [text('C# and F #')] }],
    },
    'a picture with no alt': {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'attachmentImage', attrs: { blobId: BLOB, alt: null, width: null } }] }],
    },
    'a picture with a tricky alt': {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'attachmentImage', attrs: { blobId: BLOB, alt: 'a [b] | c', width: 120 } }] }],
    },
    'two ordered lists in a row': {
      type: 'doc',
      content: [
        { type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] }] },
        { type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('b')] }] }] },
      ],
    },
    'a task list after a bullet list': {
      type: 'doc',
      content: [
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [text('b')] }] }] },
      ],
    },
    'an empty list item': {
      type: 'doc',
      content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [] }] }, { type: 'listItem', content: [{ type: 'paragraph', content: [text('b')] }] }] }],
    },
    'a list item holding a code block': {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }, { type: 'codeBlock', attrs: { language: null }, text: 'x\n  y' }] }],
        },
      ],
    },
    'a callout holding a list': {
      type: 'doc',
      content: [
        {
          type: 'callout',
          attrs: { kind: 'tip', title: 'Remember', fold: '+' },
          content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('a')] }] }] }],
        },
      ],
    },
    'a kept block inside a quote': {
      type: 'doc',
      content: [{ type: 'blockquote', content: [{ type: 'keptAsWritten', attrs: { reason: 'html' }, text: '<div>\n  x\n</div>' }] }],
    },
    'a link inside bold': {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://example.com/a_(b)', title: null } }, { type: 'bold' }] }],
        },
      ],
    },
  };
  for (const [name, doc] of Object.entries(docs)) {
    it(name, () => {
      const back = docRoundTrip(doc);
      expect(back).toEqual(parseMarkdown(serializeMarkdown(back)).doc);
      expect(nodesEqual(back, doc)).toBe(true);
    });
  }
});

describe('the Yjs form is what the editor writes', () => {
  it('stores marks as formatting attributes, one text run per block', () => {
    const { state } = markdownToState('a **b** [c](https://x.example)\n');
    const paragraph = bodyFragment(documentFrom(state)).get(0) as Y.XmlElement;
    expect(paragraph.nodeName).toBe('paragraph');
    expect(paragraph.length).toBe(1);
    const run = paragraph.get(0) as Y.XmlText;
    expect(run.toDelta()).toEqual([
      { insert: 'a ' },
      { insert: 'b', attributes: { bold: {} } },
      { insert: ' ' },
      {
        insert: 'c',
        attributes: {
          link: { href: 'https://x.example', target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null },
        },
      },
    ]);
  });

  it('stores non-null attributes only, with their real types', () => {
    const { state } = markdownToState('1. a\n\n```\ncode\n```\n\n- [x] done\n');
    const fragment = bodyFragment(documentFrom(state));
    const list = fragment.get(0) as Y.XmlElement;
    expect(list.getAttributes()).toEqual({ start: 1 });
    const code = fragment.get(1) as Y.XmlElement;
    expect(code.getAttributes()).toEqual({});
    const task = (fragment.get(2) as Y.XmlElement).get(0) as Y.XmlElement;
    expect(task.getAttributes()).toEqual({ checked: true });
  });

  it('puts inline nodes between text runs', () => {
    const { state } = markdownToState(`a\nb ![x](wrenmi:${BLOB}) c\n`);
    const paragraph = bodyFragment(documentFrom(state)).get(0) as Y.XmlElement;
    expect(paragraph.toArray().map((n) => (n instanceof Y.XmlElement ? n.nodeName : 'text'))).toEqual([
      'text',
      'hardBreak',
      'text',
      'attachmentImage',
      'text',
    ]);
  });

  it('reads back what it wrote', () => {
    const md = `# T\n\nA **b** *c* ~~d~~ ==e== <u>f</u> \`g\` [h](https://x.example "t") ![i|40](wrenmi:${BLOB}) <wrenmi:notebook/${DOC}> [[j#k|l]]\n\n> [!note] n\n> body\n\n| a | b |\n| --- | :---: |\n| 1 | 2 |\n\n- [ ] t\n\n<div>x</div>\n`;
    const { state } = markdownToState(md);
    expect(stateToMarkdown(state).markdown).toBe(md);
  });

  it('reports nodes it does not know instead of dropping their words', () => {
    const ydoc = newDocument();
    const mystery = new Y.XmlElement('mermaidDiagram');
    const words = new Y.XmlText();
    words.insert(0, 'graph TD');
    mystery.insert(0, [words]);
    bodyFragment(ydoc).insert(0, [mystery]);
    const { markdown, report } = stateToMarkdown(encodeState(ydoc));
    expect(report.unknown).toEqual(['mermaidDiagram']);
    expect(markdown).toBe('graph TD\n');
  });

  it('reads the text of an older entry the editor wrote', () => {
    const ydoc = newDocument();
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.applyDelta([{ insert: 'plain ' }, { insert: 'bold', attributes: { bold: {} } }]);
    p.insert(0, [t]);
    bodyFragment(ydoc).insert(0, [p]);
    expect(readFragment(bodyFragment(ydoc)).doc.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'plain ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }] },
    ]);
  });
});

describe('front matter', () => {
  it('is read, and kept out of the body', () => {
    const { frontMatter, doc } = parseMarkdown('---\ntitle: "A day"\ntags: [travel, "rome"]\ncreated: 2024-03-21\n---\n\nBody.\n');
    expect(frontMatter?.fields.get('title')).toBe('A day');
    expect(frontMatter?.fields.get('tags')).toEqual(['travel', 'rome']);
    expect(frontMatter?.fields.get('created')).toBe('2024-03-21');
    expect(doc.content).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Body.' }] }]);
  });

  it('reads block lists, and keeps what it cannot read as written', () => {
    const { frontMatter } = parseMarkdown('---\naliases:\n  - one\n  - two\nlocation:\n  lat: 41.9\n  lon: 12.5\n---\n');
    expect(frontMatter?.fields.get('aliases')).toEqual(['one', 'two']);
    expect(frontMatter?.unread).toEqual(['location:', '  lat: 41.9', '  lon: 12.5']);
    expect(frontMatter?.raw).toContain('lat: 41.9');
  });

  it('is not front matter without a closing line', () => {
    const { frontMatter, doc } = parseMarkdown('---\nnot closed\n');
    expect(frontMatter).toBeNull();
    expect(doc.content.length).toBeGreaterThan(0);
  });
});

describe('hostile input is bounded', () => {
  it('a paragraph of ten thousand asterisks finishes, and keeps them', () => {
    const md = `${'*a'.repeat(10_000)}\n`;
    const started = Date.now();
    const { doc } = parseMarkdown(md);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(serializeMarkdown(doc)).toBe(md);
  });

  it('deeply nested quotes finish', () => {
    const md = `${'>'.repeat(500)} deep\n`;
    const { doc } = parseMarkdown(md);
    expect(serializeMarkdown(doc).replace(/ /g, '')).toBe(md.replace(/ /g, ''));
  });
});

describe('maths, and a raised or lowered word', () => {
  const inline = (md: string): InlineNode[] => (parseMarkdown(md).doc.content[0] as unknown as { content: InlineNode[] }).content;

  it('reads `$…$` in a sentence as a formula, and writes it back as it was', () => {
    const md = 'Euler: $e^{i\\pi} + 1 = 0$, and $\\frac{a}{b}$.\n';
    expect(inline(md).filter((n) => n.type === 'mathInline').map((n) => (n as { attrs: { tex: string } }).attrs.tex)).toEqual([
      'e^{i\\pi} + 1 = 0',
      '\\frac{a}{b}',
    ]);
    expect(parseMarkdown(md).report.kept).toEqual({});
    expect(serializeMarkdown(parseMarkdown(md).doc)).toBe(md);
  });

  it('leaves money as money: a space inside the dollar, or a digit after it, is no formula', () => {
    for (const md of ['It cost $5 and $10.\n', 'Between $ 1 and 2 $ here.\n', 'From $3$4 on.\n']) {
      const nodes = inline(md);
      expect(nodes.some((n) => n.type === 'mathInline'), md).toBe(false);
      expect(serializeMarkdown(parseMarkdown(md).doc)).toBe(md);
    }
  });

  it('reads `$$ … $$` on lines of its own as a formula block, one line or many', () => {
    for (const [md, tex] of [
      ['$$\n\\int_0^1 x\\,dx\n$$\n', '\\int_0^1 x\\,dx'],
      ['$$\na = b\n\\\\ c = d\n$$\n', 'a = b\n\\\\ c = d'],
      ['$$x^2$$\n', 'x^2'],
    ] as const) {
      const block = parseMarkdown(md).doc.content[0];
      expect(block).toEqual({ type: 'mathBlock', attrs: { tex } });
    }
    expect(serializeMarkdown(parseMarkdown('$$\n\\int_0^1 x\\,dx\n$$\n').doc)).toBe('$$\n\\int_0^1 x\\,dx\n$$\n');
  });

  it('keeps a formula through the stored document', () => {
    const { state } = markdownToState('See $x^2$.\n\n$$\ny = mx + c\n$$\n');
    expect(stateToMarkdown(state).markdown).toBe('See $x^2$.\n\n$$\ny = mx + c\n$$\n');
  });

  it('reads `<sup>` and `<sub>` as raised and lowered words, and writes them back', () => {
    const md = 'H<sub>2</sub>O and x<sup>2</sup>.\n';
    const marks = inline(md).flatMap((n) => (n.type === 'text' ? (n.marks ?? []).map((m) => m.type) : []));
    expect(marks).toEqual(['subscript', 'superscript']);
    expect(serializeMarkdown(parseMarkdown(md).doc)).toBe(md);
  });
});

describe('a link to a file', () => {
  it('is read as the file it names, which goes with the export, under the link’s own words', () => {
    const ydoc = newDocument();
    const paragraph = new Y.XmlElement('paragraph');
    const link = new Y.XmlElement('wrenmiLink');
    link.setAttribute('kind', 'file');
    link.setAttribute('blobId', 'c'.repeat(32));
    link.setAttribute('docId', 'b'.repeat(32));
    link.setAttribute('label', 'the budget');
    paragraph.insert(0, [new Y.XmlText('See '), link]);
    bodyFragment(ydoc).insert(0, [paragraph]);
    const { doc, report } = readFragment(bodyFragment(documentFrom(encodeState(ydoc))));
    const read = (doc.content[0] as unknown as { content: InlineNode[] }).content.find((n) => n.type === 'attachmentFile');
    expect(read).toEqual({ type: 'attachmentFile', attrs: { blobId: 'c'.repeat(32), name: 'the budget' } });
    expect(report.unknown).toEqual([]);
  });
});

describe('the tables the editor makes, both ways', () => {
  const H = (text = '', align = '') => `<tableheader${align === '' ? '' : ` align="${align}"`} colspan="1" rowspan="1"><paragraph>${text}</paragraph></tableheader>`;
  const C = (text = '', align = '') => `<tablecell${align === '' ? '' : ` align="${align}"`} colspan="1" rowspan="1"><paragraph>${text}</paragraph></tablecell>`;
  const table = (...rows: string[][]) => `<table>${rows.map((r) => `<tablerow>${r.join('')}</tablerow>`).join('')}</table>`;
  const cases: [string, string, string][] = [
    ['a new two by two', '| | |\n| --- | --- |\n| | |\n', table([H(), H()], [C(), C()])],
    ['a column aligned', '| | |\n| --- | ---: |\n| | |\n', table([H(), H('', 'right')], [C(), C('', 'right')])],
    ['a header and its alignment after a row went above it', '| | |\n| --- | :---: |\n| h | |\n| | |\n', table([H(), H('', 'center')], [C('h'), C('', 'center')], [C(), C('', 'center')])],
    ['one cell', '| a |\n| --- |\n', table([H('a')])],
  ];
  for (const [name, md, xml] of cases) {
    it(name, () => {
      const made = markdownToState(md);
      expect(documentFrom(made.state).getXmlFragment('body').toJSON()).toBe(xml);
      const back = stateToMarkdown(made.state);
      expect(back.markdown).toBe(md);
      expect(back.report.unknown).toEqual([]);
    });
  }
});
