import { describe, expect, it } from 'vitest';

import { articleWords, emptyPageReason, pageTitleOf } from './page.js';

const PAGE = 'https://news.example/2026/story';

describe('the article around it', () => {
  it('names the page by what it says it is called, then its title, then its heading, then its site', () => {
    expect(pageTitleOf('<meta property="og:title" content="Shared &amp; titled"><title>Site | T</title>', PAGE)).toBe('Shared & titled');
    expect(pageTitleOf('<title> Plain\n title </title>', PAGE)).toBe('Plain title');
    expect(pageTitleOf('<h1>The <em>heading</em></h1>', PAGE)).toBe('The heading');
    expect(pageTitleOf('<p>nothing</p>', PAGE)).toBe('news.example');
  });

  it('counts words, not markup, and says why a page is empty', () => {
    expect(articleWords('# Title\n\n![x](https://a.example/p.png) [link](https://a.example) two words')).toBe(4);
    expect(emptyPageReason('<form><input type="password"></form>')).toBe('login');
    expect(emptyPageReason('<div>We use cookies. <button>Accept all</button></div>')).toBe('consent');
    expect(emptyPageReason('<div id="root"></div><script src="app.js"></script>')).toBe('script');
  });
});
