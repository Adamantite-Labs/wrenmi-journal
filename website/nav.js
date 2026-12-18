(() => {
  const header = document.querySelector('.navwrap');
  const toggle = header && header.querySelector('.navtoggle');
  if (!toggle) return;

  function setOpen(open) {
    header.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open);
  }

  toggle.addEventListener('click', () => setOpen(!header.classList.contains('open')));

  header.querySelectorAll('.navlinks a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !header.classList.contains('open')) return;
    setOpen(false);
    toggle.focus();
  });

  addEventListener('click', (e) => {
    if (!header.contains(e.target)) setOpen(false);
  });
})();
