# Everything the dialect can say

A paragraph with **bold**, *italic*, ~~struck~~, ==highlighted==, <u>underlined</u> and `code`, a [link](https://example.com "with a title") and <https://example.com>.
A second line of the same paragraph, after a line break.

## A picture, an entry link and a wiki link

Before ![a yellow coupe|240](wrenmi:0123456789abcdef0123456789abcdef) after, then <wrenmi:entry/fedcba9876543210fedcba9876543210> and [[Trip to Rome#Day 2|the trip]], and [that long day](wrenmi:entry/fedcba9876543210fedcba9876543210).

A voice note, ![Morning by the river \[draft\]](wrenmi:audio/00112233445566778899aabbccddeeff), and the song of that day:

![Song of the day](wrenmi:audio/ffeeddccbbaa99887766554433221100 "loop")

The receipt, kept with it: ![Receipt (March).pdf](wrenmi:file/0f1e2d3c4b5a69788796a5b4c3d2e1f0)

!<wrenmi:entry/fedcba9876543210fedcba9876543210>

### Lists

- one
- two
  - two point one
- three

3. three
4. four

- [ ] not yet
- [x] done
  - a note under it

> A quote
>
> > nested inside it

> [!warning]- Careful
> A callout, folded, with a title.

```js
const answer = 42;
```

---

| Thing | Count |
| :--- | ---: |
| apples | 3<br>(green) |
| pears \| quinces | 10 |


The empty paragraph above is the second blank line.

<div class="clip">Kept: <img src="https://tracker.example/pixel.gif" onerror="alert(1)"></div>

Maths in a sentence: $e^{i\pi} + 1 = 0$, water is H<sub>2</sub>O and a square is x<sup>2</sup>.

$$
\int_0^1 x\,dx = \frac{1}{2}
$$

```math
\sum_{n=1}^{\infty} \frac{1}{n^2}
```

A footnote kept as written.[^gone]

A note on these words.[^1]

See [the site][site].

[site]: https://example.com

```dataview
TABLE file.mtime FROM #journal
```

%% a comment %%

![a web picture](https://example.com/logo.png)

![a web picture with a width|200](https://example.com/logo.png)

[a script link](javascript:alert(1))

| a | b |
| --- | --- |
| ragged |

    indented code

- [ ] a task
- a plain item

[^1]: Its words, *marked*, with [a link](https://example.com).
