(() => {
  const ICONS = `
    <svg class="icon-sprite" aria-hidden="true">
      <symbol id="gd-i-arrow-up" viewBox="0 0 24 24"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></symbol>
      <symbol id="gd-i-chevron-left" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></symbol>
      <symbol id="gd-i-chevron-right" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></symbol>
      <symbol id="gd-i-download" viewBox="0 0 24 24"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></symbol>
      <symbol id="gd-i-folder-yellow" viewBox="0 0 40 32"><path d="M2 6a3 3 0 0 1 3-3h9.2l3.6 3.6H35a3 3 0 0 1 3 3V27a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" fill="#e8a825"/><rect x="2" y="9.5" width="36" height="20.5" rx="3" fill="#ffcf4d"/></symbol>
      <symbol id="gd-i-minus" viewBox="0 0 24 24"><path d="M5 12h14"/></symbol>
      <symbol id="gd-i-pointer-click" viewBox="0 0 24 24"><path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/></symbol>
      <symbol id="gd-i-square" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/></symbol>
      <symbol id="gd-i-x" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></symbol>
      <symbol id="gd-i-zip-folder" viewBox="0 0 40 32"><path d="M2 6a3 3 0 0 1 3-3h9.2l3.6 3.6H35a3 3 0 0 1 3 3V27a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" fill="#e8a825"/><rect x="2" y="9.5" width="36" height="20.5" rx="3" fill="#ffcf4d"/><rect x="18.5" y="3.6" width="3" height="26.4" fill="#a7adb5"/><path d="M18.5 6.5h3M18.5 9.5h3M18.5 22.5h3M18.5 25.5h3M18.5 28.5h3" stroke="#e4e7eb" stroke-width="1"/><rect x="17" y="12" width="6" height="8" rx="1.5" fill="#d3d7dc" stroke="#7d838c" stroke-width="1"/></symbol>
      <symbol id="gd-i-help" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></symbol>
    </svg>`;

  const DIALOGS = `
    <dialog class="guide theme-light" id="guide-mac" aria-labelledby="gd-mac">
      <div class="gd-head">
        <p class="gd-started" hidden><svg class="ic" aria-hidden="true"><use href="#gd-i-download"/></svg><span><b>Your download has started</b> Here&rsquo;s what to expect when you open it the first time!</span></p>
        <h2 id="gd-mac">Opening Wrenmi Journal on a Mac</h2>
        <p>Apple hasn't notarised Wrenmi Journal yet, so macOS stops it the first time. You only have to allow it once.</p>
        <button class="gd-close" type="button" aria-label="Close"><svg class="ic" aria-hidden="true"><use href="#gd-i-x"/></svg></button>
      </div>

      <ol class="gd-progress">
        <li><button type="button"><span class="gd-num">1</span><span class="gd-label">Open the app</span></button></li>
        <li><button type="button"><span class="gd-num">2</span><span class="gd-label">Allow it in Settings</span></button></li>
        <li><button type="button"><span class="gd-num">3</span><span class="gd-label">Open it anyway</span></button></li>
      </ol>

      <div class="gd-steps" aria-live="polite">
        <section class="gd-step" aria-labelledby="gd-mac-1">
          <div class="gd-stage">
            <figure class="gd-shot" style="--ratio: 546 / 536">
              <img src="assets/mac-open-not-opened.webp" width="546" height="536" loading="lazy" alt="A macOS message: &ldquo;Wrenmi Journal&rdquo; Not Opened. Apple could not verify &ldquo;Wrenmi Journal&rdquo; is free of malware that may harm your Mac or compromise your privacy. The buttons are Done and Move to Bin.">
              <i class="gd-ring gd-at-done"></i>
            </figure>
          </div>
          <div class="gd-text">
            <h3 id="gd-mac-1">Open the app</h3>
            <p>Unpack the ZIP and open Wrenmi Journal. macOS says it was not opened. Choose <strong>Done</strong>, not the blue <em>Move to Bin</em>.</p>
          </div>
        </section>

        <section class="gd-step" aria-labelledby="gd-mac-2" hidden>
          <div class="gd-stage">
            <figure class="gd-shot" style="--ratio: 1446 / 854">
              <img src="assets/mac-open-settings.webp" width="1446" height="854" loading="lazy" alt="System Settings, Privacy &amp; Security. In the Security section, next to &ldquo;Wrenmi Journal&rdquo; was blocked to protect your Mac, is an Open Anyway button.">
              <i class="gd-ring gd-at-search"></i>
              <i class="gd-ring gd-at-allow"></i>
            </figure>
          </div>
          <div class="gd-text">
            <h3 id="gd-mac-2">Allow it in System Settings</h3>
            <p>Open <strong>System Settings</strong> from the Apple menu and search for <em>Privacy &amp; Security</em>. Scroll down to <em>Security</em> and choose <strong>Open Anyway</strong>.</p>
            <p class="gd-aside">The button only appears after you've tried to open the app, and goes away after about an hour. If it isn't there, open the app again.</p>
          </div>
        </section>

        <section class="gd-step" aria-labelledby="gd-mac-3" hidden>
          <div class="gd-stage">
            <figure class="gd-shot" style="--ratio: 522 / 704">
              <img src="assets/mac-open-confirm.webp" width="522" height="704" loading="lazy" alt="A macOS message asking &ldquo;Open Wrenmi Journal?&rdquo;, with the buttons Move to Bin, Open Anyway and Done.">
              <i class="gd-ring gd-at-confirm"></i>
            </figure>
          </div>
          <div class="gd-text">
            <h3 id="gd-mac-3">Open it anyway</h3>
            <p>macOS asks once more. Choose <strong>Open Anyway</strong>, not the blue <em>Move to Bin</em>. Then enter your password or use Touch ID if macOS asks.</p>
            <p class="gd-aside">macOS remembers your choice, so next time the app opens straight away.</p>
          </div>
        </section>
      </div>

      <div class="gd-nav">
        <button class="release ghost gd-back" type="button"><svg class="ic" aria-hidden="true"><use href="#gd-i-chevron-left"/></svg>Back</button>
        <span class="gd-count" aria-hidden="true"></span>
        <button class="release gd-next" type="button"><span>Next</span><svg class="ic" aria-hidden="true"><use href="#gd-i-chevron-right"/></svg></button>
      </div>
    </dialog>

    <dialog class="guide theme-light" id="guide-windows" aria-labelledby="gd-win">
      <div class="gd-head">
        <p class="gd-started" hidden><svg class="ic" aria-hidden="true"><use href="#gd-i-download"/></svg><span><b>Your download has started</b> Here&rsquo;s what to expect when you open it the first time!</span></p>
        <h2 id="gd-win">Opening Wrenmi Journal on Windows</h2>
        <p>Wrenmi Journal isn't signed with a Windows certificate yet, so Windows warns you the first time you open it.</p>
        <button class="gd-close" type="button" aria-label="Close"><svg class="ic" aria-hidden="true"><use href="#gd-i-x"/></svg></button>
      </div>

      <ol class="gd-progress">
        <li><button type="button"><span class="gd-num">1</span><span class="gd-label">Extract the ZIP</span></button></li>
        <li><button type="button"><span class="gd-num">2</span><span class="gd-label">Choose More info</span></button></li>
        <li><button type="button"><span class="gd-num">3</span><span class="gd-label">Run it anyway</span></button></li>
      </ol>

      <div class="gd-steps" aria-live="polite">
        <section class="gd-step" aria-labelledby="gd-win-1">
          <div class="gd-stage">
            <div class="gd-explorer" role="img" aria-label="Two File Explorer windows. In Downloads is Wrenmi-Journal-win.zip. After right-clicking it and choosing Extract all, the folder Wrenmi-Journal-win holds Wrenmi Journal.exe, which you double-click.">
              <div class="gd-win">
                <div class="gd-win-bar"><svg class="gd-win-folder"><use href="#gd-i-folder-yellow"/></svg><span>Downloads</span><span class="gd-win-ctl"><svg class="ic"><use href="#gd-i-minus"/></svg><svg class="ic"><use href="#gd-i-square"/></svg><svg class="ic"><use href="#gd-i-x"/></svg></span></div>
                <div class="gd-win-nav"><svg class="ic"><use href="#gd-i-chevron-left"/></svg><svg class="ic"><use href="#gd-i-chevron-right"/></svg><svg class="ic"><use href="#gd-i-arrow-up"/></svg><span></span></div>
                <div class="gd-win-body">
                  <span class="gd-item"><svg class="gd-item-icon"><use href="#gd-i-zip-folder"/></svg>Wrenmi-Journal-win.zip</span>
                </div>
              </div>
              <span class="gd-arrow"><small>Right-click</small>Extract all<svg class="ic"><use href="#gd-i-chevron-right"/></svg></span>
              <div class="gd-win">
                <div class="gd-win-bar"><svg class="gd-win-folder"><use href="#gd-i-folder-yellow"/></svg><span>Wrenmi-Journal-win</span><span class="gd-win-ctl"><svg class="ic"><use href="#gd-i-minus"/></svg><svg class="ic"><use href="#gd-i-square"/></svg><svg class="ic"><use href="#gd-i-x"/></svg></span></div>
                <div class="gd-win-nav"><svg class="ic"><use href="#gd-i-chevron-left"/></svg><svg class="ic"><use href="#gd-i-chevron-right"/></svg><svg class="ic"><use href="#gd-i-arrow-up"/></svg><span></span></div>
                <div class="gd-win-body">
                  <span class="gd-item"><img class="gd-item-icon" src="assets/wrenmi-icon.png" alt="" width="28" height="28">Wrenmi Journal.exe<i class="gd-ring"></i></span>
                  <span class="gd-hint"><svg class="ic"><use href="#gd-i-pointer-click"/></svg>Double-click</span>
                </div>
              </div>
            </div>
          </div>
          <div class="gd-text">
            <h3 id="gd-win-1">Extract the ZIP</h3>
            <p>Right-click the ZIP and choose <strong>Extract all</strong>. In the folder it makes, double-click <strong>Wrenmi Journal.exe</strong>. Open it from that folder, not from inside the ZIP.</p>
          </div>
        </section>

        <section class="gd-step" aria-labelledby="gd-win-2" hidden>
          <div class="gd-stage">
            <figure class="gd-shot" style="--ratio: 533 / 501">
              <img src="assets/windows-open-more-info.webp" width="533" height="501" loading="lazy" alt="A blue Windows message: Windows protected your PC. Microsoft Defender SmartScreen prevented an unrecognised app from starting. Below the text is a More info link, and at the bottom a Don&rsquo;t run button.">
              <i class="gd-ring gd-at-more"></i>
            </figure>
          </div>
          <div class="gd-text">
            <h3 id="gd-win-2">Choose More info</h3>
            <p>Windows shows <em>Windows protected your PC</em>. Choose <strong>More info</strong>, the small link under the text.</p>
            <p class="gd-aside">Where Smart App Control is on, Windows can block the app without offering a way to run it. The only way round that is to turn Smart App Control off in <em>Windows Security &rsaquo; App &amp; browser control</em>, which lowers protection for the whole computer and on some versions of Windows cannot be undone without reinstalling.</p>
          </div>
        </section>

        <section class="gd-step" aria-labelledby="gd-win-3" hidden>
          <div class="gd-stage">
            <figure class="gd-shot" style="--ratio: 530 / 500">
              <img src="assets/windows-open-run.webp" width="530" height="500" loading="lazy" alt="The same message, now showing App: Wrenmi Journal.exe and Publisher: Unknown publisher, with the buttons Run anyway and Don&rsquo;t run.">
              <i class="gd-ring gd-at-run"></i>
            </figure>
          </div>
          <div class="gd-text">
            <h3 id="gd-win-3">Run it anyway</h3>
            <p>The message now names the app, with <em>Unknown publisher</em> because it isn't signed. Choose <strong>Run anyway</strong>. The first start can take around 15 seconds before the window appears, so give it a moment. Later starts are quicker.</p>
            <p class="gd-aside">Windows only checks a downloaded copy the first time it starts.</p>
          </div>
        </section>
      </div>

      <div class="gd-nav">
        <button class="release ghost gd-back" type="button"><svg class="ic" aria-hidden="true"><use href="#gd-i-chevron-left"/></svg>Back</button>
        <span class="gd-count" aria-hidden="true"></span>
        <button class="release gd-next" type="button"><span>Next</span><svg class="ic" aria-hidden="true"><use href="#gd-i-chevron-right"/></svg></button>
      </div>
    </dialog>`;

  function startGuide(id, hash) {
    const dialog = document.getElementById(id);
    const steps = [...dialog.querySelectorAll('.gd-step')];
    const marks = [...dialog.querySelectorAll('.gd-progress button')];
    const started = dialog.querySelector('.gd-started');
    const back = dialog.querySelector('.gd-back');
    const next = dialog.querySelector('.gd-next');
    const count = dialog.querySelector('.gd-count');
    const last = steps.length - 1;
    let current = 0;

    function show(index) {
      current = index;
      steps.forEach((step, i) => {
        step.hidden = i !== index;
      });
      marks.forEach((mark, i) => {
        mark.classList.toggle('done', i < index);
        if (i === index) mark.setAttribute('aria-current', 'step');
        else mark.removeAttribute('aria-current');
      });
      back.disabled = index === 0;
      next.classList.toggle('is-last', index === last);
      next.querySelector('span').textContent = index === last ? 'Done' : 'Next';
      count.textContent = `${index + 1} of ${steps.length}`;
    }

    function open(fromDownload = false) {
      started.hidden = !fromDownload;
      dialog.querySelectorAll('img[loading="lazy"]').forEach((img) => {
        img.loading = 'eager';
      });
      show(0);
      if (!dialog.open) dialog.showModal();
      next.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    }

    function openFromHash() {
      if (location.hash === hash) open();
    }

    next.addEventListener('click', () => (current < last ? show(current + 1) : dialog.close()));
    back.addEventListener('click', () => show(current - 1));
    marks.forEach((mark, i) => mark.addEventListener('click', () => show(i)));
    dialog.querySelector('.gd-close').addEventListener('click', () => dialog.close());

    const onBackdrop = (event) => {
      const box = dialog.getBoundingClientRect();
      const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      return event.target === dialog && !inside;
    };
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressedBackdrop = onBackdrop(event);
    });
    dialog.addEventListener('click', (event) => {
      if (pressedBackdrop && onBackdrop(event)) dialog.close();
      pressedBackdrop = false;
    });

    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' && current < last) show(current + 1);
      if (event.key === 'ArrowLeft' && current > 0) show(current - 1);
    });

    dialog.addEventListener('close', () => {
      if (location.hash === hash) window.history.replaceState(null, '', location.pathname + location.search);
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest(`a[href="${hash}"]`)) return;
      event.preventDefault();
      open();
    });

    window.addEventListener('hashchange', openFromHash);
    openFromHash();
    return open;
  }

  document.body.insertAdjacentHTML('beforeend', ICONS + DIALOGS);

  const guides = {
    macos: startGuide('guide-mac', '#open-on-mac'),
    windows: startGuide('guide-windows', '#open-on-windows'),
  };

  window.openGuide = (os, fromDownload) => guides[os]?.(fromDownload);
})();
