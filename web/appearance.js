// The site's colours: a theme, an accent and a board, chosen in "Appearance" and kept on this device.
// A plain script in <head>, so the page is painted in the chosen colours from the first frame.
// The colours themselves live in style.css, keyed by the data-theme / data-accent / data-board attributes.
(() => {
  const KEY = 'appearance';
  const CHOICES = {
    theme: { graphite: 'Graphite', midnight: 'Midnight', walnut: 'Walnut', plum: 'Plum', light: 'Light' },
    accent: { gold: 'Gold', blue: 'Blue', teal: 'Teal', silver: 'Silver', violet: 'Violet' },
    board: { wood: 'Wood', slate: 'Slate', blue: 'Blue', green: 'Green' },
  };
  const DEFAULTS = { theme: 'graphite', accent: 'gold', board: 'wood' };
  const root = document.documentElement;

  function saved() {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* unreadable or blocked storage: defaults */ }
    const look = { ...DEFAULTS };
    for (const part of Object.keys(CHOICES)) if (Object.hasOwn(CHOICES[part], stored[part])) look[part] = stored[part];
    return look;
  }

  let look = saved();
  function apply() {
    for (const part of Object.keys(CHOICES)) root.dataset[part] = look[part];
    const bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.content = getComputedStyle(root).getPropertyValue('--bg').trim() || bar.content;
    for (const button of document.querySelectorAll('#look [data-part]')) {
      button.setAttribute('aria-pressed', String(look[button.dataset.part] === button.dataset.value));
    }
  }
  function choose(next) {
    look = next;
    try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* the choice lasts until the page closes */ }
    apply();
  }
  apply();

  document.addEventListener('DOMContentLoaded', () => {
    for (const box of document.querySelectorAll('#look [data-choices]')) {
      const part = box.dataset.choices;
      for (const [value, name] of Object.entries(CHOICES[part])) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.part = part;
        button.dataset.value = value;
        // The sample carries the same attribute as the page would, so it shows that choice's real colours.
        const sample = document.createElement('span');
        sample.className = 'sample';
        sample.dataset[part] = value;
        button.append(sample);
        if (part === 'accent') button.setAttribute('aria-label', name);
        else button.append(name);
        button.onclick = () => choose({ ...look, [part]: value });
        box.append(button);
      }
    }
    const reset = document.getElementById('look-reset');
    if (reset) reset.onclick = () => choose({ ...DEFAULTS });
    apply();
  });
  // Another tab changed the colours.
  addEventListener('storage', (event) => { if (event.key === KEY) { look = saved(); apply(); } });
})();
