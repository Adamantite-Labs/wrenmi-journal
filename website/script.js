const REPO = 'https://github.com/Adamantite-Labs/wrenmi-journal';
const DOCS = `${REPO}/blob/main/docs`;
const DOWNLOAD = `${REPO}/releases/latest/download`;
const EXTERNAL = 'target="_blank" rel="noopener noreferrer"';

// Operating-system logos: Font Awesome Free 7.3.1, brand icons "linux", "apple", "windows" and "android".
// Icons licensed CC BY 4.0 (https://fontawesome.com/license/free). Copyright 2026 Fonticons, Inc.
const osLogo = (viewBox, d) =>
  `<svg class="os-logo" viewBox="${viewBox}" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;

const OS_ICONS = {
  linux: osLogo('0 0 448 512', 'M220.9 123.3c1 .5 1.8 1.7 3 1.7 1.1 0 2.8-.4 2.9-1.5 .2-1.4-1.9-2.3-3.2-2.9-1.7-.7-3.9-1-5.5-.1-.4 .2-.8 .7-.6 1.1 .3 1.3 2.3 1.1 3.4 1.7zM199 125c1.2 0 2-1.2 3-1.7 1.1-.6 3.1-.4 3.5-1.6 .2-.4-.2-.9-.6-1.1-1.6-.9-3.8-.6-5.5 .1-1.3 .6-3.4 1.5-3.2 2.9 .1 1 1.8 1.5 2.8 1.4zM420 403.8c-3.6-4-5.3-11.6-7.2-19.7-1.8-8.1-3.9-16.8-10.5-22.4-1.3-1.1-2.6-2.1-4-2.9-1.3-.8-2.7-1.5-4.1-2 9.2-27.3 5.6-54.5-3.7-79.1-11.4-30.1-31.3-56.4-46.5-74.4-17.1-21.5-33.7-41.9-33.4-72 .5-45.9 5.1-131.2-75.8-131.3-102.4-.2-76.8 103.4-77.9 135.2-1.7 23.4-6.4 41.8-22.5 64.7-18.9 22.5-45.5 58.8-58.1 96.7-6 17.9-8.8 36.1-6.2 53.3-6.5 5.8-11.4 14.7-16.6 20.2-4.2 4.3-10.3 5.9-17 8.3s-14 6-18.5 14.5c-2.1 3.9-2.8 8.1-2.8 12.4 0 3.9 .6 7.9 1.2 11.8 1.2 8.1 2.5 15.7 .8 20.8-5.2 14.4-5.9 24.4-2.2 31.7 3.8 7.3 11.4 10.5 20.1 12.3 17.3 3.6 40.8 2.7 59.3 12.5 19.8 10.4 39.9 14.1 55.9 10.4 11.6-2.6 21.1-9.6 25.9-20.2 12.5-.1 26.3-5.4 48.3-6.6 14.9-1.2 33.6 5.3 55.1 4.1 .6 2.3 1.4 4.6 2.5 6.7l0 .1c8.3 16.7 23.8 24.3 40.3 23 16.6-1.3 34.1-11 48.3-27.9 13.6-16.4 36-23.2 50.9-32.2 7.4-4.5 13.4-10.1 13.9-18.3 .4-8.2-4.4-17.3-15.5-29.7zM223.8 87.3c9.8-22.2 34.2-21.8 44-.4 6.5 14.2 3.6 30.9-4.3 40.4-1.6-.8-5.9-2.6-12.6-4.9 1.1-1.2 3.1-2.7 3.9-4.6 4.8-11.8-.2-27-9.1-27.3-7.3-.5-13.9 10.8-11.8 23-4.1-2-9.4-3.5-13-4.4-1-6.9-.3-14.6 2.9-21.8zM183.1 75.8c10.1 0 20.8 14.2 19.1 33.5-3.5 1-7.1 2.5-10.2 4.6 1.2-8.9-3.3-20.1-9.6-19.6-8.4 .7-9.8 21.2-1.8 28.1 1 .8 1.9-.2-5.9 5.5-15.6-14.6-10.5-52.1 8.4-52.1zm-13.6 60.7c6.2-4.6 13.6-10 14.1-10.5 4.7-4.4 13.5-14.2 27.9-14.2 7.1 0 15.6 2.3 25.9 8.9 6.3 4.1 11.3 4.4 22.6 9.3 8.4 3.5 13.7 9.7 10.5 18.2-2.6 7.1-11 14.4-22.7 18.1-11.1 3.6-19.8 16-38.2 14.9-3.9-.2-7-1-9.6-2.1-8-3.5-12.2-10.4-20-15-8.6-4.8-13.2-10.4-14.7-15.3-1.4-4.9 0-9 4.2-12.3zm3.3 334c-2.7 35.1-43.9 34.4-75.3 18-29.9-15.8-68.6-6.5-76.5-21.9-2.4-4.7-2.4-12.7 2.6-26.4l0-.2c2.4-7.6 .6-16-.6-23.9-1.2-7.8-1.8-15 .9-20 3.5-6.7 8.5-9.1 14.8-11.3 10.3-3.7 11.8-3.4 19.6-9.9 5.5-5.7 9.5-12.9 14.3-18 5.1-5.5 10-8.1 17.7-6.9 8.1 1.2 15.1 6.8 21.9 16l19.6 35.6c9.5 19.9 43.1 48.4 41 68.9zm-1.4-25.9c-4.1-6.6-9.6-13.6-14.4-19.6 7.1 0 14.2-2.2 16.7-8.9 2.3-6.2 0-14.9-7.4-24.9-13.5-18.2-38.3-32.5-38.3-32.5-13.5-8.4-21.1-18.7-24.6-29.9s-3-23.3-.3-35.2c5.2-22.9 18.6-45.2 27.2-59.2 2.3-1.7 .8 3.2-8.7 20.8-8.5 16.1-24.4 53.3-2.6 82.4 .6-20.7 5.5-41.8 13.8-61.5 12-27.4 37.3-74.9 39.3-112.7 1.1 .8 4.6 3.2 6.2 4.1 4.6 2.7 8.1 6.7 12.6 10.3 12.4 10 28.5 9.2 42.4 1.2 6.2-3.5 11.2-7.5 15.9-9 9.9-3.1 17.8-8.6 22.3-15 7.7 30.4 25.7 74.3 37.2 95.7 6.1 11.4 18.3 35.5 23.6 64.6 3.3-.1 7 .4 10.9 1.4 13.8-35.7-11.7-74.2-23.3-84.9-4.7-4.6-4.9-6.6-2.6-6.5 12.6 11.2 29.2 33.7 35.2 59 2.8 11.6 3.3 23.7 .4 35.7 16.4 6.8 35.9 17.9 30.7 34.8-2.2-.1-3.2 0-4.2 0 3.2-10.1-3.9-17.6-22.8-26.1-19.6-8.6-36-8.6-38.3 12.5-12.1 4.2-18.3 14.7-21.4 27.3-2.8 11.2-3.6 24.7-4.4 39.9-.5 7.7-3.6 18-6.8 29-32.1 22.9-76.7 32.9-114.3 7.2zm257.4-11.5c-.9 16.8-41.2 19.9-63.2 46.5-13.2 15.7-29.4 24.4-43.6 25.5s-26.5-4.8-33.7-19.3c-4.7-11.1-2.4-23.1 1.1-36.3 3.7-14.2 9.2-28.8 9.9-40.6 .8-15.2 1.7-28.5 4.2-38.7 2.6-10.3 6.6-17.2 13.7-21.1 .3-.2 .7-.3 1-.5 .8 13.2 7.3 26.6 18.8 29.5 12.6 3.3 30.7-7.5 38.4-16.3 9-.3 15.7-.9 22.6 5.1 9.9 8.5 7.1 30.3 17.1 41.6 10.6 11.6 14 19.5 13.7 24.6zM173.4 148.7c2 1.9 4.7 4.5 8 7.1 6.6 5.2 15.8 10.6 27.3 10.6 11.6 0 22.5-5.9 31.8-10.8 4.9-2.6 10.9-7 14.8-10.4s5.9-6.3 3.1-6.6-2.6 2.6-6 5.1c-4.4 3.2-9.7 7.4-13.9 9.8-7.4 4.2-19.5 10.2-29.9 10.2s-18.7-4.8-24.9-9.7c-3.1-2.5-5.7-5-7.7-6.9-1.5-1.4-1.9-4.6-4.3-4.9-1.4-.1-1.8 3.7 1.7 6.5z'),
  macos: osLogo('0 0 384 512', 'M319.1 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7-55.8 .9-115.1 44.5-115.1 133.2 0 26.2 4.8 53.3 14.4 81.2 12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zM262.5 104.5c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z'),
  windows: osLogo('0 0 448 512', 'M0 93.7l183.6-25.3 0 177.4-183.6 0 0-152.1zM0 418.3l183.6 25.3 0-175.2-183.6 0 0 149.9zm203.8 28l244.2 33.7 0-211.6-244.2 0 0 177.9zm0-380.6l0 180.1 244.2 0 0-213.8-244.2 33.7z'),
  android: osLogo('0 0 640 512', 'M131.2 61.9c5.3-.5 10.6 .6 15.3 3s8.6 6.2 11.3 10.8c17 29.5 34.2 58.9 51.2 88.4 3.5-1.4 7-2.7 10.5-3.9 31.3-10.9 64.2-16.6 97.4-16.9 1 0 2.1 0 3.2 0 38.1 0 76.2 7 111.6 21.1L483 75.7c1.8-3.2 4.3-6 7.2-8.2s6.2-3.9 9.8-4.8c3.1-.8 6.4-1.1 9.6-.8 4.2 .4 8.3 1.7 11.9 3.8 4 2.4 7.3 5.7 9.7 9.7 2 3.4 3.3 7.2 3.8 11.2s.1 8-1.2 11.7c-.6 1.9-1.4 3.7-2.4 5.5l-49.7 85.8c19.5 12.2 37.6 26.5 53.9 42.8 12.3 12.2 23.5 25.4 33.5 39.5 8.2 11.5 15.6 23.6 22.2 36.2 17.5 33.6 28.6 70.5 32.7 108.1l-608 0c4.1-37.7 15.2-74.5 32.7-108.1 14.5-27.9 33.4-53.5 55.7-75.7 16.5-16.4 34.7-30.9 54.5-43.1l-49.5-85.4c-3.7-6.4-4.7-14.1-2.8-21.2 1.9-7.1 6.4-13.1 12.7-16.8 3.6-2.2 7.7-3.5 11.9-3.8zm67.3 215.8c-12.2-8.1-30.1-2.5-40.1 12.5s-8.2 33.8 3.9 41.9 30.1 2.5 40.1-12.5 8.2-33.8-3.9-41.9zm283.6 12.5c-10-15-27.9-20.6-40.1-12.5s-13.9 26.9-3.9 41.9c10 15 27.9 20.6 40.1 12.5s13.9-26.9 3.9-41.9z'),
  ios: osLogo('0 0 384 512', 'M319.1 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7-55.8 .9-115.1 44.5-115.1 133.2 0 26.2 4.8 53.3 14.4 81.2 12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zM262.5 104.5c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z'),
};

// GitHub mark (Octicons "mark-github", MIT licence)
const GITHUB_MARK = `<svg class="gh-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;

function randomBytes(count) {
  return [...crypto.getRandomValues(new Uint8Array(count))].map((b) =>
    b.toString(16).padStart(2, '0')
  );
}

function hexRows(rows, perRow, withOffset = false) {
  return Array.from({ length: rows }, (_, i) => {
    const bytes = randomBytes(perRow).join(' ');
    const offset = (i * perRow).toString(16).padStart(8, '0');
    return withOffset ? `<span class="hex-offset">${offset}</span>  ${bytes}` : bytes;
  }).join('\n');
}

function flow(steps, joins) {
  return `<div class="flow">${steps
    .map(([text, strong], i) => {
      const step = `<span class="flow-step${strong ? ' strong' : ''}">${text}</span>`;
      return i < joins.length ? `${step}<span class="flow-join">${joins[i]}</span>` : step;
    })
    .join('')}</div>`;
}

function caption(text) {
  return `<span class="graphic-caption">${text}</span>`;
}

const features = {
  deniability: {
    title: 'Up to three journals, each with its own password',
    body: 'One journal file can hold up to three separate journals. Without a password, nobody can tell whether it holds one journal or three.',
    example: 'You keep everyday entries in one journal and private ones in another. If someone makes you open the file, you can open the everyday one, and nothing in the file shows the other is there.',
    tech: [
      'Every slot is filled when the Wrenmi Journal Vault is created. Unused slots get a journal sealed under a random password that is discarded, so used and unused slots are indistinguishable.',
      'Every failed unlock returns the same error after the same Argon2id cost.',
      'The number of journals is fixed at creation.',
      `More in the guide: <a class="textlink" href="${DOCS}/guide.md#3-using-more-than-one-journal" ${EXTERNAL}>how to keep a hidden journal hidden</a>.`,
    ],
    graphic: () =>
      `<div class="slots">${[1, 2, 3]
        .map(() => `<div class="slot"><code>${hexRows(4, 4)}</code></div>`)
        .join('')}</div>` + caption('Without a password, every part of the file looks like this'),
  },

  unrecognisable: {
    title: "The file doesn't say what it is",
    body: 'Most files start with a label that tells programs what they are. A Wrenmi Journal Vault has none. To anyone without the password it looks like random data, and you can give it any name.',
    example: 'Someone going through your USB stick sees a file called "old-backup" among everything else. No program opens it, and nothing in it says what it is.',
    tech: [
      'No magic number, version field or fixed extension. Every file length is valid.',
      'The size you pick (about 100 MB, 500 MB or 4 GB) is varied at random by up to 5%.',
    ],
    graphic: () =>
      `<div class="hexdump"><div class="hexdump-head">old-backup &middot; 517 MB</div><code>${hexRows(6, 8, true)}</code></div>` +
      caption('What someone without the password sees'),
  },

  keys: {
    title: 'Supports FIDO2 security keys',
    body: 'A hardware security key is a small USB device, the kind some people use to sign in to email. You can set a journal so it only opens with your password and the key together.',
    extra: 'Want to be extra sneaky? Your password on its own can open one journal, and the same password with the key can open a different one. Nothing in the file shows whether a journal needs a key, and nothing is stored on the key itself.',
    example: "Someone watches you type your password. It doesn't help them: the key is on your keyring.",
    tech: [
      'FIDO2 keys with the hmac-secret extension. Credentials are non-resident, so nothing about Wrenmi is stored on the key.',
      'Up to three keys per journal. Once the first is added, the password alone no longer opens the journal.',
      'Optional recovery words: 24 BIP39 words that open the journal without the password or key.',
      `More in the guide: <a class="textlink" href="${DOCS}/guide.md#43-recovery-words" ${EXTERNAL}>looking after your recovery words</a>.`,
    ],
    graphic: () =>
      flow(
        [
          ['Password', false],
          ['Security key', true],
          ['Journal opens', false],
        ],
        ['+', '&darr;']
      ),
  },

  open: {
    title: 'Anyone can check how it works',
    body: 'The code is public, so anyone can check that the app does what this site says. The file format is published too, so your journal can still be read if this app disappears.',
    tech: [
      'Licensed under the GNU GPL v3.',
      'Releases come with SHA-256 checksums signed with minisign. Dependencies are pinned by version and hash.',
    ],
    graphic: () => `
      <div class="graphic-single">
        <div class="big-icon">&lang;&rang;</div>
        <strong>GNU GPL v3</strong>
      </div>`,
  },
};

const systems = {
  linux: {
    name: 'Linux',
    desc: 'An AppImage: a single file that runs without being installed. Runs on current Ubuntu, Debian, Fedora, Linux Mint, Arch and most other distributions (it needs glibc 2.28 or newer).',
    files: [
      ['Linux, x86-64', 'Wrenmi-Journal-x86_64.AppImage'],
      ['Linux, ARM64', 'Wrenmi-Journal-arm64.AppImage'],
    ],
    firstStart: 'Allow the file to run, in its properties or with <code>chmod +x</code>. Then open it.',
  },
  windows: {
    name: 'Windows',
    desc: 'A ZIP for 64-bit Windows. Nothing is installed: extract it and run.',
    files: [['Windows, x64', 'Wrenmi-Journal-win.zip']],
    firstStart:
      'Choose <em>Extract all</em>, then open <code>Wrenmi Journal.exe</code>. If Windows shows <em>Windows protected your PC</em>, choose <em>More info</em>, then <em>Run anyway</em>, and give it around 15 seconds to open. That&rsquo;s only the first time: after that it opens normally, and faster. Where Smart App Control is on, Windows can block it with no way to run it. <a class="howto" href="#open-on-windows"><svg class="ic" aria-hidden="true"><use href="#gd-i-help"/></svg>Show me how</a>',
  },
  macos: {
    name: 'macOS',
    desc: 'One application for Intel and Apple silicon. Needs macOS 13 or newer.',
    files: [['macOS 13+, Intel and Apple silicon', 'Wrenmi-Journal-universal-mac.zip']],
    firstStart:
      'Unpack it and open the application. macOS refuses the first time: go to <em>System Settings &rsaquo; Privacy &amp; Security</em> and choose <em>Open Anyway</em>. <a class="howto" href="#open-on-mac"><svg class="ic" aria-hidden="true"><use href="#gd-i-help"/></svg>Show me how</a>',
  },
};

function selectTab(tablistId, attr, key) {
  document.querySelectorAll(`#${tablistId} .tab:not(:disabled)`).forEach((tab) => {
    const selected = tab.dataset[attr] === key;
    tab.setAttribute('aria-selected', selected);
    tab.tabIndex = selected ? 0 : -1;
  });
}

function showFeature(key) {
  const f = features[key];
  selectTab('feature-tabs', 'feature', key);

  document.querySelector('#feature-panel').innerHTML = `
    <div class="fade">
      <h3>${f.title}</h3>
      <p>${f.body}</p>
      ${f.extra ? `<p>${f.extra}</p>` : ''}
      ${f.example ? `<p class="example"><span>Example</span>${f.example}</p>` : ''}
      <details class="tech">
        <summary>Technical details</summary>
        <ul>
          ${f.tech.map((t) => `<li>${t}</li>`).join('')}
          <li>The <a class="textlink" href="${DOCS}/threat-model.md" ${EXTERNAL}>threat model</a> lists what Wrenmi protects against and what it doesn't.</li>
        </ul>
      </details>
    </div>
    <div class="feature-graphic fade">${f.graphic()}</div>
  `;
}

function showOS(key) {
  const os = systems[key];
  selectTab('os-tabs', 'os', key);

  const rows = os.files
    .map(
      ([label, file]) => `
        <div class="download-row">
          <div><strong>${label}</strong><small><code>${file}</code></small></div>
          <a class="release" href="${DOWNLOAD}/${file}">Download</a>
        </div>`
    )
    .join('');

  const github = `
    <div class="download-row github-row">
      <div><strong>${GITHUB_MARK}GitHub</strong><small>Every file, older versions and the source code</small></div>
      <span class="github-links">
        <a class="release ghost" href="${REPO}/releases/latest" ${EXTERNAL}>Releases</a>
        <a class="release ghost" href="${REPO}" ${EXTERNAL}>Source code</a>
      </span>
    </div>`;

  document.querySelector('#os-panel').innerHTML = `
    <div class="fade">
      <div class="platform-heading">
        <span class="platform-icon">${OS_ICONS[key]}</span>
        <h3>Wrenmi Journal for ${os.name}</h3>
      </div>
      <p>${os.desc}</p>
      <div class="download-list">${rows}${github}</div>
      <p class="download-note"><strong>First start:</strong> ${os.firstStart}</p>
    </div>
  `;

  document.querySelector('#preview-title').textContent = `Wrenmi Journal \u00b7 ${os.name}`;
}

function bindTabs(tablistId, attr, handler) {
  const tabs = [...document.querySelectorAll(`#${tablistId} .tab:not(:disabled)`)];

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => handler(tab.dataset[attr]));

    tab.addEventListener('keydown', (e) => {
      let next;
      if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
      if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
      if (e.key === 'Home') next = 0;
      if (e.key === 'End') next = tabs.length - 1;

      if (next !== undefined) {
        e.preventDefault();
        handler(tabs[next].dataset[attr]);
        tabs[next].focus();
      }
    });
  });
}

bindTabs('feature-tabs', 'feature', showFeature);
bindTabs('os-tabs', 'os', showOS);

document.querySelectorAll('a[data-os]').forEach((link) => {
  link.addEventListener('click', () => showOS(link.dataset.os));
});

function openVerifyFromHash() {
  if (location.hash === '#verify') document.querySelector('#verify').open = true;
}
window.addEventListener('hashchange', openVerifyFromHash);

function detectOS() {
  const ua = navigator.userAgent;
  const platform = navigator.userAgentData?.platform || navigator.platform || '';

  if (/Android|iPhone|iPad|iPod|CrOS/i.test(ua)) return null;
  if (/Mac/i.test(platform) && navigator.maxTouchPoints > 1) return null;
  if (/Win/i.test(platform) && /Windows/.test(ua)) return 'windows';
  if (/Mac/i.test(platform) && /Macintosh/.test(ua)) return 'macos';
  if (/Linux/i.test(platform) && /Linux/.test(ua)) return 'linux';
  return null;
}

function offerDownload(key) {
  const button = document.querySelector('#hero-download');
  const { name, files } = systems[key];
  button.innerHTML = `${OS_ICONS[key]}Download for ${name}`;
  if (files.length === 1) button.href = `${DOWNLOAD}/${files[0][1]}`;
  else button.addEventListener('click', () => showOS(key));
}

document.querySelectorAll('[data-icon]').forEach((el) => {
  el.innerHTML = OS_ICONS[el.dataset.icon];
});

function startDeniabilityDemo() {
  const demo = document.getElementById('deniability-demo');
  if (!demo || demo.hidden) return;

  const screen = demo.querySelector('.demo-screen');
  const dots = demo.querySelector('.aw-dots');
  const open = demo.querySelector('.aw-open');
  const badge = demo.querySelector('.demo-badge');
  const label = demo.querySelector('.demo-label');
  const bar = demo.querySelector('.demo-timeline span');
  const playButton = demo.querySelector('[data-demo="play"]');
  const playIcon = playButton.querySelector('use');

  const JOURNALS = {
    1: {
      dots: 8,
      locked: 'One encrypted file',
      typing: 'Typing the first password\u2026',
      opening: 'Opening the file\u2026',
      open: 'Everyday journal',
    },
    2: {
      dots: 12,
      locked: 'The same file',
      typing: 'Typing another password\u2026',
      opening: 'Opening the same file\u2026',
      open: 'Private journal',
    },
  };

  const FADE = 600;
  const WAIT = 1400;
  const TYPE = 2200;
  const TYPED = 700;
  const OPEN = 1200;
  const HOLD = 6000;
  const TYPING = FADE + WAIT;
  const READY = TYPING + TYPE;
  const OPENING = READY + TYPED;
  const SHOWN = OPENING + OPEN;
  const HALF = SHOWN + FADE + HOLD;
  const LOOP = 2 * HALF;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let playing = !reduceMotion.matches;
  let onScreen = false;
  let elapsed = 0;
  let last = null;
  let frame = null;
  const shown = {};

  function set(key, value, apply) {
    if (shown[key] === value) return;
    shown[key] = value;
    apply(value);
  }

  function draw(time) {
    const key = time < HALF ? '1' : '2';
    const step = JOURNALS[key];
    const t = time % HALF;

    let password = key;
    let caption;
    let locked = true;
    let count = step.dots;
    let opening = false;
    let journal = null;

    if (t < TYPING) {
      password = 'locked';
      caption = step.locked;
      count = 0;
    } else if (t < READY) {
      caption = step.typing;
      count = Math.min(step.dots, Math.floor(((t - TYPING) / TYPE) * step.dots) + 1);
    } else if (t < OPENING) {
      caption = step.typing;
    } else if (t < SHOWN) {
      caption = step.opening;
      opening = true;
      journal = key;
    } else {
      caption = step.open;
      opening = true;
      locked = false;
      journal = key;
    }

    if (journal !== null) set('journal', journal, (v) => { screen.dataset.show = v; });
    set('locked', locked, (v) => screen.classList.toggle('is-locked', v));
    set('count', count, (v) => { dots.textContent = '\u2022'.repeat(v); });
    set('ready', count > 0, (v) => open.classList.toggle('ready', v));
    set('opening', opening, (v) => { open.textContent = v ? 'Opening\u2026' : 'Open'; });
    set('password', password, (v) => {
      badge.dataset.password = v;
      badge.textContent = v === 'locked' ? 'Locked' : `Password ${v}`;
    });
    set('caption', caption, (v) => { label.textContent = v; });
    bar.style.transform = `scaleX(${time / LOOP})`;
  }

  function tick(now) {
    frame = null;
    if (!playing || !onScreen || document.hidden) {
      last = null;
      return;
    }
    if (last !== null) elapsed = (elapsed + Math.min(now - last, 50)) % LOOP;
    last = now;
    draw(elapsed);
    frame = requestAnimationFrame(tick);
  }

  function run() {
    if (playing && onScreen && !document.hidden && frame === null) {
      last = null;
      frame = requestAnimationFrame(tick);
    }
  }

  function setPlaying(value) {
    playing = value;
    const word = playing ? 'Pause' : 'Play';
    playButton.setAttribute('aria-label', `${word} animation`);
    playButton.title = `${word} animation`;
    playIcon.setAttribute('href', playing ? '#i-pause' : '#i-play');
    if (!playing && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    run();
  }

  playButton.addEventListener('click', () => setPlaying(!playing));
  demo.querySelector('[data-demo="replay"]').addEventListener('click', () => {
    elapsed = 0;
    draw(elapsed);
    setPlaying(true);
  });
  demo.querySelector('[data-demo="switch"]').addEventListener('click', () => {
    setPlaying(false);
    const key = elapsed < HALF ? '1' : '2';
    const target = elapsed % HALF < SHOWN ? key : key === '1' ? '2' : '1';
    elapsed = (target === '1' ? 0 : HALF) + SHOWN + FADE;
    draw(elapsed);
  });

  document.addEventListener('visibilitychange', run);
  reduceMotion.addEventListener('change', (event) => {
    if (event.matches) setPlaying(false);
  });
  new IntersectionObserver((seen) => {
    onScreen = seen[0].isIntersecting;
    run();
  }).observe(demo);

  demo.querySelector('.demo-controls').hidden = false;
  draw(0);
  setPlaying(playing);
}

function startDeniabilitySwitch() {
  const demo = document.getElementById('deniability-switch');
  if (!demo || demo.hidden) return;

  const keys = [...demo.querySelectorAll('.dn-key')];
  const dots = keys.map((key) => [...key.querySelectorAll('.dn-field i')]);
  const bars = keys.map((key) => key.querySelector('.dn-bar'));
  const screen = demo.querySelector('.dn-screen');
  const pauseButton = demo.querySelector('.dn-pause');
  const pauseIcon = pauseButton.querySelector('use');

  const SWAP = 350;
  const DOT = 85;
  const SETTLE = 300;
  const LENGTH = 7000;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let autoplay = !reduceMotion.matches;
  let once = false;
  let onScreen = false;
  let hovered = false;
  let focused = false;
  let index = 0;
  let time = 0;
  let last = null;
  let frame = null;
  const shown = {};

  function set(key, value, apply) {
    if (shown[key] === value) return;
    shown[key] = value;
    apply(value);
  }

  function draw() {
    const count = dots[index].length;
    const still = reduceMotion.matches;
    const typed = still ? count : Math.max(0, Math.min(count, Math.floor((time - SWAP) / DOT) + 1));
    const open = still || time >= SWAP + count * DOT + SETTLE;
    const name = keys[index].dataset.key;

    set('index', index, (v) => {
      demo.dataset.show = name;
      keys.forEach((key, i) => {
        key.setAttribute('aria-pressed', String(i === v));
        bars[i].style.transform = 'scaleX(0)';
      });
    });
    if (still || time >= SWAP) set('journal', name, (v) => { screen.dataset.journal = v; });
    set('typed', `${index}:${typed}`, () => {
      dots[index].forEach((dot, i) => dot.classList.toggle('is-typed', i < typed));
    });
    set('open', open, (v) => demo.classList.toggle('is-open', v));
    bars[index].style.transform = `scaleX(${time / LENGTH})`;
  }

  const moving = () => (autoplay || once) && onScreen && !document.hidden;

  function tick(now) {
    frame = null;
    if (!moving()) {
      last = null;
      return;
    }
    if (last !== null) time += Math.min(now - last, 50);
    last = now;

    if (time >= LENGTH) {
      if (autoplay && !hovered && !focused) {
        index = (index + 1) % keys.length;
        time = 0;
      } else {
        time = LENGTH;
        once = false;
        last = null;
        draw();
        return;
      }
    }
    draw();
    frame = requestAnimationFrame(tick);
  }

  function run() {
    if (moving() && frame === null) {
      last = null;
      frame = requestAnimationFrame(tick);
    }
  }

  function setAutoplay(value) {
    autoplay = value;
    once = false;
    const word = autoplay ? 'Pause' : 'Play';
    pauseButton.setAttribute('aria-label', `${word} animation`);
    pauseButton.title = `${word} animation`;
    pauseIcon.setAttribute('href', autoplay ? '#i-pause' : '#i-play');
    if (!autoplay && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    run();
  }

  keys.forEach((key, i) => {
    key.addEventListener('click', () => {
      index = i;
      time = reduceMotion.matches ? LENGTH : 0;
      if (!autoplay && !reduceMotion.matches) once = true;
      draw();
      run();
    });
  });
  pauseButton.addEventListener('click', () => setAutoplay(!autoplay));

  demo.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') hovered = true;
  });
  demo.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    hovered = false;
    run();
  });
  demo.addEventListener('focusin', (event) => {
    focused = event.target.matches(':focus-visible');
  });
  demo.addEventListener('focusout', (event) => {
    if (demo.contains(event.relatedTarget)) return;
    focused = false;
    run();
  });

  document.addEventListener('visibilitychange', run);
  reduceMotion.addEventListener('change', (event) => {
    if (event.matches) setAutoplay(false);
  });
  new IntersectionObserver((seen) => {
    onScreen = seen[0].isIntersecting;
    run();
  }, { threshold: 0.35 }).observe(demo.querySelector('.dn-stage'));

  if (!autoplay) time = LENGTH;
  draw();
  setAutoplay(autoplay);
}

function startFeatureTour() {
  const section = document.getElementById('journal');
  const win = section && section.querySelector('.jw-window');
  if (!win) return;

  const split = section.querySelector('.journal-split');
  const list = section.querySelector('.journal-list');
  const items = [...list.querySelectorAll('li[data-view]:not([hidden])')];
  const picks = items.map((item) => item.querySelector('.jl-pick'));
  const url = win.querySelector('.jw-url');
  const hint = win.querySelector('.jw-hint');
  const addPage = win.querySelector('.jw-add-page');
  const main = win.querySelector('.jw-main');
  const boldButton = main.querySelector('.jw-b');
  const italicButton = main.querySelector('.jw-i');
  const first = main.querySelector('.jw-p1');
  const second = main.querySelector('.jw-p2');
  const links = [...main.querySelectorAll('.jw-prose li')];
  const linkText = links.map((link) => link.innerHTML);
  const files = {
    web: win.querySelector('.jw-web'),
    audio: win.querySelector('.jw-audio'),
    doc: win.querySelector('.jw-doc'),
  };
  const tags = { web: win.querySelector('.jw-tag-web'), doc: win.querySelector('.jw-tag-doc') };
  const used = win.querySelector('.jw-used');
  const history = win.querySelector('.jw-history');
  const settings = win.querySelector('.jw-settings');
  const settingsButton = win.querySelector('.jw-settings-btn');
  const usage = win.querySelector('.aw-usage i');
  const pauseButton = section.querySelector('.jw-pause');
  const pauseIcon = pauseButton.querySelector('use');
  const address = url.textContent;

  const STAGE = { write: 0, web: 1, files: 2, history: 3, import: 4, look: 5 };
  const LENGTH = { write: 12000, web: 10000, files: 7000, history: 9000, import: 12500, look: 21300 };
  const OTHER = 6000;

  const SENTENCE = ['This journal is stored in ', 'one encrypted file', ' on this computer, and opens with its password.'];
  const DRAFT = ' There is no cloud.';
  const ERASED = 'cloud.'.length;
  const FIX = 'account and no server.';
  const HEADING = 'internal links:';
  const TYPE_FIRST = [500, 3100];
  const SELECT = [3500, 4000];
  const BOLD = 4300;
  const DESELECT = 4900;
  const TYPE_DRAFT = [5100, 5700];
  const ERASE = [6200, 6500];
  const TYPE_FIX = [6700, 7400];
  const ITALIC = 7800;
  const TYPE_HEADING = [8000, 8500];
  const PLAIN = 8700;
  const LINKS = [9000, 9500];

  const TYPE_ADDRESS = [700, 2700];
  const PRESS = 3500;
  const SAVED = 4200;

  const AUDIO = 600;
  const DOC = 1300;

  const PICK = 3000;

  const SETTINGS_PRESS = 250;
  const OPEN_SETTINGS = 700;
  const MARKDOWN = 3000;
  const BACK = 5600;

  const LOOKS = [
    'classic-blue-dark', 'orchid-dark', 'tide-blue-dark', 'fern-green-dark', 'sunflower-dark',
    'classic-blue-mixed', 'orchid-mixed', 'tide-blue-mixed',
    'fern-green-light', 'sunflower-light',
  ].map((name, i) => [800 + i * 2000, name]);

  const CARET = '<span class="jw-caret"></span>';
  const share = (t, [from, to]) => Math.min(Math.max((t - from) / (to - from), 0), 1);
  const part = (text, t, span) => text.slice(0, Math.round(share(t, span) * text.length));
  const during = (t, [from, to]) => t > from && t < to;

  function writing(t) {
    const [before, bold, after] = SENTENCE;
    const out = { first: '', second: '', links: 0, bold: false, italic: false, typing: false };

    if (t < SELECT[0]) {
      out.first = part(before + bold + after, t, TYPE_FIRST) + CARET;
      out.typing = during(t, TYPE_FIRST);
      return out;
    }
    if (t < DESELECT) {
      const picked = Math.round(share(t, SELECT) * bold.length);
      const inside = t >= BOLD ? `<b>${bold}</b>` : bold.slice(0, picked);
      const rest = t >= BOLD ? '' : bold.slice(picked);
      out.first = `${before}<mark class="jw-sel">${inside}</mark>${rest}${after}`;
      out.bold = t >= BOLD;
      return out;
    }

    let more;
    if (t < ERASE[0]) more = part(DRAFT, t, TYPE_DRAFT);
    else if (t < TYPE_FIX[0]) more = DRAFT.slice(0, DRAFT.length - Math.round(share(t, ERASE) * ERASED));
    else more = DRAFT.slice(0, -ERASED) + part(FIX, t, TYPE_FIX);
    out.first = `${before}<b>${bold}</b>${after}${more}`;
    out.typing = during(t, TYPE_DRAFT) || during(t, ERASE) || during(t, TYPE_FIX);
    if (t < ITALIC) {
      out.first += CARET;
      return out;
    }

    out.italic = t < PLAIN;
    out.second = `<i>${part(HEADING, t, TYPE_HEADING)}</i>`;
    out.typing ||= during(t, TYPE_HEADING);
    out.links = LINKS.filter((at) => t >= at).length;
    if (out.links === 0) out.second += CARET;
    return out;
  }

  const finished = {
    first: `${SENTENCE[0]}<b>${SENTENCE[1]}</b>${SENTENCE[2]}${DRAFT.slice(0, -ERASED)}${FIX}`,
    second: `<i>${HEADING}</i>`,
    links: links.length,
    bold: false,
    italic: false,
    typing: false,
  };

  const bars = items.map((item) => {
    const bar = document.createElement('span');
    bar.className = 'jl-bar';
    bar.setAttribute('aria-hidden', 'true');
    item.append(bar);
    return bar;
  });

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let autoplay = !reduceMotion.matches;
  let once = false;
  let hovered = false;
  let focused = false;
  let onScreen = false;
  let index = 0;
  let time = 0;
  let last = null;
  let frame = null;
  const shown = {};

  function set(key, value, apply) {
    if (shown[key] === value) return;
    shown[key] = value;
    apply(value);
  }

  const lengthOf = (i) => LENGTH[items[i].dataset.view] ?? OTHER;

  function draw() {
    const stage = STAGE[items[index].dataset.view] ?? 6;
    const t = time;
    const text = stage === 0 && !reduceMotion.matches ? writing(t) : finished;

    let view = stage === 0 ? 'write' : 'entry';
    if (stage === 3) view = 'history';
    if (stage === 4 && t >= OPEN_SETTINGS) view = t < BACK ? 'settings' : 'imported';
    if (stage > 4) view = 'imported';
    let typed = address.length;
    let pressed = false;
    if (stage === 1 && t < SAVED) {
      view = 'web-ask';
      if (!reduceMotion.matches) typed = Math.round(share(t, TYPE_ADDRESS) * address.length);
      pressed = t >= PRESS;
    }

    const has = {
      web: stage > 1 || (stage === 1 && t >= SAVED),
      audio: stage > 2 || (stage === 2 && t >= AUDIO),
      doc: stage > 2 || (stage === 2 && t >= DOC),
    };
    const fresh = {
      web: stage === 1 && has.web,
      audio: stage === 2 && has.audio,
      doc: stage === 2 && has.doc,
    };
    let full = 0;
    if (has.web) full = 1;
    if (has.audio) full = 9;
    if (has.doc) full = 10;

    set('view', view, (v) => { win.dataset.view = v; });
    set('typing', text.typing, (v) => win.classList.toggle('is-typing', v));
    set('first', text.first, (v) => { first.innerHTML = v; });
    set('second', text.second, (v) => { second.innerHTML = v; });
    set('links', text.links + (stage === 0 ? 'caret' : ''), () => {
      links.forEach((link, i) => {
        link.classList.toggle('is-out', i >= text.links);
        const caret = stage === 0 && i === text.links - 1 ? CARET : '';
        link.innerHTML = linkText[i] + caret;
      });
    });
    set('bold', text.bold, (v) => boldButton.classList.toggle('on', v));
    set('italic', text.italic, (v) => italicButton.classList.toggle('on', v));

    for (const name of Object.keys(files)) {
      set(`has-${name}`, has[name], (v) => files[name].classList.toggle('is-out', !v));
      set(`new-${name}`, fresh[name], (v) => files[name].classList.toggle('is-new', v));
    }
    for (const name of Object.keys(tags)) {
      set(`tag-${name}`, has[name], (v) => tags[name].classList.toggle('is-out', !v));
    }
    set('full', full, (v) => {
      used.textContent = `${v}% full`;
      usage.style.setProperty('--used', `${v}%`);
    });

    const picked = stage > 3 || (stage === 3 && (t >= PICK || reduceMotion.matches));
    const pick = picked ? 'old' : 'new';
    set('pick', pick, (v) => { history.dataset.pick = v; });

    let look = '';
    if (stage === 5) for (const [at, name] of LOOKS) if (t >= at || reduceMotion.matches) look = name;
    set('look', look, (v) => {
      if (v) win.dataset.look = v;
      else delete win.dataset.look;
    });

    const markdown = stage === 4 && t >= MARKDOWN;
    set('source', markdown ? 'md' : 'wrenmi', (v) => { settings.dataset.source = v; });
    const opening = stage === 4 && t >= SETTINGS_PRESS && t < OPEN_SETTINGS;
    set('settings-press', opening, (v) => settingsButton.classList.toggle('press', v));

    set('typed', typed, (v) => { url.textContent = address.slice(0, v); });
    set('hint', typed === address.length, (v) => hint.classList.toggle('waiting', !v));
    set('pressed', pressed, (v) => addPage.classList.toggle('press', v));
    set('index', index, (v) => {
      items.forEach((item, i) => {
        item.classList.toggle('is-active', i === v);
        picks[i].setAttribute('aria-pressed', String(i === v));
        bars[i].style.transform = 'scaleX(0)';
      });
    });
    bars[index].style.transform = `scaleX(${t / lengthOf(index)})`;
  }

  const moving = () => (autoplay || once) && onScreen && !document.hidden;

  function tick(now) {
    frame = null;
    if (!moving()) {
      last = null;
      return;
    }
    if (last !== null) time += Math.min(now - last, 50);
    last = now;

    const length = lengthOf(index);
    if (time >= length) {
      if (autoplay && !hovered && !focused) {
        index = (index + 1) % items.length;
        time = 0;
      } else {
        time = length;
        once = false;
        last = null;
        draw();
        return;
      }
    }
    draw();
    frame = requestAnimationFrame(tick);
  }

  function run() {
    if (moving() && frame === null) {
      last = null;
      frame = requestAnimationFrame(tick);
    }
  }

  function setAutoplay(value) {
    autoplay = value;
    once = false;
    const word = autoplay ? 'Pause' : 'Play';
    pauseButton.setAttribute('aria-label', `${word} the feature tour`);
    pauseButton.title = `${word} the feature tour`;
    pauseIcon.setAttribute('href', autoplay ? '#i-pause' : '#i-play');
    if (!autoplay && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    run();
  }

  picks.forEach((pick, i) => {
    pick.addEventListener('click', () => {
      index = i;
      time = 0;
      if (!autoplay) once = true;
      draw();
      run();
    });
  });
  pauseButton.addEventListener('click', () => setAutoplay(!autoplay));

  split.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') hovered = true;
  });
  split.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    hovered = false;
    run();
  });
  split.addEventListener('focusin', (event) => {
    focused = event.target.matches(':focus-visible');
  });
  split.addEventListener('focusout', (event) => {
    if (split.contains(event.relatedTarget)) return;
    focused = false;
    run();
  });

  document.addEventListener('visibilitychange', run);
  reduceMotion.addEventListener('change', (event) => {
    if (event.matches) setAutoplay(false);
  });
  new IntersectionObserver((seen) => {
    onScreen = seen[0].isIntersecting;
    run();
  }, { threshold: 0.35 }).observe(win);

  if (!autoplay) time = lengthOf(index);
  list.classList.add('is-tour');
  pauseButton.hidden = false;
  draw();
  setAutoplay(autoplay);
}

function openGuideOnDownload() {
  document.addEventListener('click', (event) => {
    const link = event.target.closest(`a[href^="${DOWNLOAD}/"]`);
    if (!link) return;
    const file = link.getAttribute('href').slice(DOWNLOAD.length + 1);
    const os = ['macos', 'windows'].find((key) => systems[key].files.some(([, name]) => name === file));
    if (os) window.openGuide(os, true);
  });
}

const GUIDE_TABS = { '#open-on-mac': 'macos', '#open-on-windows': 'windows' };
window.addEventListener('hashchange', () => {
  if (GUIDE_TABS[location.hash]) showOS(GUIDE_TABS[location.hash]);
});

showFeature('deniability');
const detected = detectOS();
showOS(GUIDE_TABS[location.hash] || detected || 'linux');
if (detected) offerDownload(detected);
openVerifyFromHash();
openGuideOnDownload();
startDeniabilityDemo();
startDeniabilitySwitch();
startFeatureTour();
