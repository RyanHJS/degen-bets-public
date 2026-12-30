(() => {
  const root = document.documentElement;
  const key = 'board-theme';
  try {
    root.dataset.theme = localStorage.getItem(key) === 'light' ? 'light' : 'dark';
  } catch {
    root.dataset.theme = 'dark';
  }

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.querySelector('#theme-toggle');
    if (!toggle) return;
    const updateLabel = () => {
      const light = root.dataset.theme === 'light';
      toggle.textContent = light ? 'Dark mode' : 'Light mode';
    };
    updateLabel();
    toggle.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      updateLabel();
      try { localStorage.setItem(key, root.dataset.theme); } catch {}
    });
  });
})();
