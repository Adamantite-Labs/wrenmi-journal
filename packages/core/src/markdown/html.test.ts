import { describe, expect, it } from 'vitest';

import { decodeEntities, htmlToMarkdown } from './html.js';
import { parseBody } from './index.js';

const md = (html: string, page?: string): string => htmlToMarkdown(html, { page }).markdown;

describe('what a page becomes', () => {
  it('keeps headings, paragraphs, emphasis, links, quotes, rules and code', () => {
    expect(
      md(
        '<h1>Title</h1><p>A <b>bold</b>, <em>slanted</em>, <s>gone</s> and <code>x()</code> word, ' +
          'and a <a href="https://x.example/a">link</a>.</p><blockquote><p>Said.</p></blockquote><hr>' +
          '<pre><code>line one\n  line two</code></pre>',
      ),
    ).toBe(
      '# Title\n\nA **bold**, *slanted*, ~~gone~~ and `x()` word, and a [link](https://x.example/a).\n\n' +
        '> Said.\n\n---\n\n```\nline one\n  line two\n```',
    );
  });

  it('keeps lists, numbered from where the page started them, nested under their item', () => {
    expect(md('<ol start="3"><li>three<ul><li>inner</li></ul></li><li>four</li></ol>')).toBe('3. three\n   - inner\n4. four');
  });

  it('keeps a table as a table, and a one-column one as lines', () => {
    expect(md('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>x|y</td></tr></table>')).toBe(
      '| A | B |\n| --- | --- |\n| 1 | x\\|y |',
    );
    expect(md('<table><tr><td>one</td></tr><tr><td>two</td></tr></table>')).toBe('one\n\ntwo');
  });

  it('takes the article, then the main content, and leaves the site around it', () => {
    const page = (inner: string) =>
      `<html><body><header><a href="/">Site</a></header><nav>Menu</nav>${inner}<aside>Related</aside><footer>Terms</footer></body></html>`;
    expect(md(page('<main><article><h1>Story</h1><p>Words.</p></article><section>More stories</section></main>'))).toBe('# Story\n\nWords.');
    expect(md(page('<main><h1>Page</h1><p>Words.</p></main>'))).toBe('# Page\n\nWords.');
    expect(md(page('<article><p>One.</p></article><article><p>Two.</p></article>'))).toBe('One.\n\nTwo.');
  });

  it('keeps an article’s own header, which holds its heading', () => {
    expect(md('<article><header><h1>Story</h1><p>By someone</p></header><p>Words.</p></article>')).toBe('# Story\n\nBy someone\n\nWords.');
  });

  it('leaves out the page’s controls and whatever it hid, but not a picture it hid', () => {
    const out = md(
      '<p>Text<button>View image in fullscreen</button><span aria-hidden="true">icon</span>' +
        '<span hidden>secret</span><span style="display: none">gone</span> end</p>' +
        '<div aria-hidden="true"><img src=":/' + 'a'.repeat(32) + '" alt="kept"></div>',
    );
    expect(out).toBe(`Text end\n\n![kept](:/${'a'.repeat(32)})`);
  });

  it('never lets the page’s script, style or drawing through, even written to confuse a reader', () => {
    const out = md(
      '<p>a</p><script>alert("<p>x</p>")</script><style>p{}</style><svg><text>icon</text></svg>' +
        '<scr<script>ipt>alert(2)</script><p>b</p><!-- <p>hidden</p> --><iframe src="https://x.example"></iframe>',
    );
    expect(out).not.toMatch(/alert\("|<script|p\{\}|icon|hidden|iframe/);
    expect(out).toContain('ipt>alert(2)');
    expect(out).toContain('a');
    expect(out).toContain('b');
  });
});

describe('pictures', () => {
  it('keeps the source app’s pictures and the web’s, the page as the web picture’s title', () => {
    const out = htmlToMarkdown(
      `<p><img src=":/${'a'.repeat(32)}" alt="Ours"> <img src="https://cdn.example/b.jpg" alt="Theirs"></p>`,
      { page: 'https://news.example/story' },
    );
    expect(out.markdown).toBe(`![Ours](:/${'a'.repeat(32)}) ![Theirs](https://cdn.example/b.jpg "https://news.example/story")`);
    expect(out.pictures).toBe(2);
  });

  it('puts a picture inside a link beside the link, so neither is lost', () => {
    expect(md(`<a href="https://x.example/big"><img src=":/${'a'.repeat(32)}"> Bigger</a>`)).toBe(
      `![](:/${'a'.repeat(32)}) [Bigger](https://x.example/big)`,
    );
    expect(md(`<a href="https://x.example/big"><img src=":/${'a'.repeat(32)}"></a>`)).toBe(`![](:/${'a'.repeat(32)})`);
  });

  it('leaves out what has nothing to keep: a data: icon, a relative address', () => {
    expect(md('<p><img src="data:image/png;base64,AAAA"><img src="/logo.png">Words</p>')).toBe('Words');
  });
});

describe('text stays text', () => {
  it('escapes what would be markup, and only that', () => {
    const out = md('<p>*not bold* [not a link] &lt;b&gt; $5 and 3.9% up, 50% off, a ~ and an =.</p>');
    expect(out).toBe('\\*not bold\\* \\[not a link\\] \\<b> \\$5 and 3.9% up, 50% off, a ~ and an =.');
    expect(parseBody(`${out}\n`).doc.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '*not bold* [not a link] <b> $5 and 3.9% up, 50% off, a ~ and an =.' }] },
    ]);
  });

  it('does not let a line of text become a list or a heading', () => {
    expect(parseBody(`${md('<p>- not a list<br>1. not a number<br># not a heading</p>')}\n`).doc.content.map((b) => b.type)).toEqual([
      'paragraph',
    ]);
  });

  it('decodes entities, named and numbered, and leaves an unknown one as written', () => {
    expect(decodeEntities('&amp; &eacute; &#233; &#xE9; &nbsp;&bogus; &#0;')).toBe('& &eacute; é é  &bogus; �');
  });

  it('collapses the page’s whitespace as a browser does, and keeps a line break', () => {
    expect(md('<p>  one\n   two  <br>three </p>')).toBe('one two\nthree');
  });
});

describe('a hostile page', () => {
  it('reads a page nested far deeper than any is written, without running out of stack', () => {
    const deep = '<div>'.repeat(100_000) + 'bottom' + '</div>'.repeat(100_000);
    expect(md(deep)).toBe('bottom');
  });

  it('reads an unclosed tag, an unclosed comment and a stray < as text where they are', () => {
    expect(md('<p>a < b <i>open')).toBe('a \\< b *open*');
    expect(md('<p>before</p><!-- never closed <p>after</p>')).toBe('before');
  });
});
