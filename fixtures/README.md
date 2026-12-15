# Test fixtures

| | |
|---|---|
| `test-vault` | A real container the tests open. Password: `wrenmi-test-vault-do-not-use-for-real-data`. Do not open it in the app: opening a container changes it |
| `scratch/` | Your own copy to open and change. Not committed |
| `attachments/yellow-coupe.png` | A picture with invented camera, GPS and author metadata |
| `audio/` | One second of a 440 Hz tone per format, with invented tags |
| `markdown/` | Exports from Day One, Obsidian and Joplin, for the importers |
| `sqlite/` | A database with overflow pages, for the SQLite reader |

```bash
npm run vault:scratch   # make fixtures/scratch/vault
npm run vault:reset     # replace it with a fresh copy
```

The pictures and the news page in `markdown/` were made for these tests. Two things in `markdown/joplin/` were not:

- Joplin's own welcome notes, their pictures and its privacy policy: from [Joplin](https://github.com/laurent22/joplin), AGPL-3.0-or-later.
- The *Greenwich* page: from [Malagasy Wikipedia](https://mg.wikipedia.org/wiki/Greenwich), by its contributors, CC BY-SA 4.0.

`attachments/yellow-coupe.png` must not change. `node scripts/make-attachment-fixture.mjs --check` checks it.
