(() => {
  const nav = document.querySelector('.side-nav');
  if (!nav) return;

  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const sections = links.map((link) => document.querySelector(link.hash));
  let current = null;

  function update() {
    const line = window.innerHeight / 3;
    let reading = sections[0];
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= line) reading = section;
    }
    const atBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    if (atBottom) reading = sections[sections.length - 1];

    if (reading === current) return;
    current = reading;
    links.forEach((link, i) => {
      if (sections[i] === reading) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  let queued = false;
  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  }

  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  update();
})();
