(() => {
  function openFromHash() {
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (target?.tagName === 'DETAILS') target.open = true;
  }

  addEventListener('hashchange', openFromHash);
  openFromHash();
})();
