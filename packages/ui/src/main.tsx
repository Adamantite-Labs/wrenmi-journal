import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { ClipboardWatch } from './ClipboardWatch.js';
import { bridgeTransport } from './transport.js';
import './styles.css';
import './titlebar.css';
import './inset.css';
import './scrollbar.css';
import './buttons.css';
import './fields.css';
import './type.css';
import './menu.css';
import './sidebar.css';
import './modal.css';
import { watchAppearance } from './appearance.js';
import { FocusKeeper } from './keyboard.js';
import { TitleBar, hasOwnTitleBar } from './TitleBar.js';

const host = document.getElementById('root');
if (host === null) throw new Error('no #root element');

watchAppearance();

document.documentElement.dataset['theme'] = 'dusk';
document.documentElement.dataset['tint'] = 'graphite';

if (hasOwnTitleBar()) {
  document.documentElement.classList.add('own-titlebar');
  const bar = document.createElement('div');
  bar.id = 'titlebar';
  document.body.prepend(bar);
  createRoot(bar).render(<TitleBar />);
}

createRoot(host).render(
  <StrictMode>
    <App transport={bridgeTransport()} />
    <ClipboardWatch />
    <FocusKeeper />
  </StrictMode>,
);
