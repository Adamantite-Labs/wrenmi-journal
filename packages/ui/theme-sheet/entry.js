/* global document, location, URLSearchParams */
import { createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App.tsx';
import { fakeBackend } from '../src/fake-backend.ts';
import { watchAppearance } from '../src/appearance.ts';
import { FocusKeeper } from '../src/keyboard.ts';
import '../src/styles.css';
import '../src/titlebar.css';
import '../src/inset.css';
import '../src/scrollbar.css';
import '../src/buttons.css';
import '../src/fields.css';
import '../src/type.css';
import '../src/menu.css';
import '../src/sidebar.css';
import '../src/modal.css';

watchAppearance();
document.documentElement.dataset.theme = 'dusk';
document.documentElement.dataset.tint = 'graphite';

const unlocked = new URLSearchParams(location.search).get('scene') !== 'login';
const backend = fakeBackend({ unlocked });
const day = 86_400_000;
const start = 1_699_950_000_000;
[
  ['Packing list for the coast', 2, ['travel']],
  ['Notes from the garden', 5, ['garden']],
  ['First week at the new job', 9, ['work']],
  ['Book club: The Overstory', 14, ['reading']],
].forEach(([title, ago, tags], i) => {
  const at = start - ago * day;
  backend.seed({ docId: String(i + 1).repeat(32), title, tags, createdAt: at, updatedAt: at });
});
createRoot(document.getElementById('root')).render(
  createElement(Fragment, null, createElement(App, { transport: backend }), createElement(FocusKeeper)),
);
