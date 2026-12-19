// Version switching for A/B tests. The program puts this script into every page
// it serves, the current build's and the saved older ones (/v/ID), so even a
// build from before this existed gets the switch.
//
// Settings: an older build only knows the sliders it had. When it saves, the
// sliders it doesn't know are kept from the file, so going back and forth never
// loses a setting.
(() => {
  if (window.__visualizerVersions) return;
  window.__visualizerVersions = true;

  // ---- settings that survive older builds --------------------------------------
  const send = window.fetch.bind(window);
  // Read now, before the page's own script starts: a local file, so it is quick.
  let filed = null;
  try {
    const x = new XMLHttpRequest();
    x.open('GET', '/settings', false);
    x.send();
    if (x.status === 200) filed = JSON.parse(x.responseText);
  } catch { /* no file yet */ }
  let full = Promise.resolve(filed);
  // The first builds kept their settings in the browser only ('settings',
  // 'riser', 'source'). Give them the file's, and send their changes to it.
  const store = Storage.prototype.setItem, oldKeys = { settings: 'settings', riser: 'riser', source: 'source' };
  if (filed && filed.settings) {
    store.call(localStorage, 'settings', JSON.stringify(filed.settings));
    if ('riser' in filed) store.call(localStorage, 'riser', filed.riser ? '1' : '0');
    if (filed.source) store.call(localStorage, 'source', JSON.stringify(filed.source));
  }
  Storage.prototype.setItem = function (key, value) {
    store.call(this, key, value);
    if (this !== localStorage || !(key in oldKeys)) return;
    let v = value;
    try { v = key === 'riser' ? value === '1' : JSON.parse(value); } catch { return; }
    void window.fetch('/settings', { method: 'POST', keepalive: true, body: JSON.stringify({ at: Date.now(), [key]: v }) });
  };
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!init || String(init.method).toUpperCase() !== 'POST' || !/^(\/|https?:\/\/127\.0\.0\.1:\d+\/)settings$/.test(url) || typeof init.body !== 'string')
      return send(input, init);
    let mine;
    try { mine = JSON.parse(init.body); } catch { return send(input, init); }
    const merged = full.then(old => {
      const both = old && typeof old === 'object' ? { ...old, ...mine, settings: { ...(old.settings || {}), ...(mine.settings || {}) } } : mine;
      return both;
    });
    full = merged;
    return merged.then(both => send(input, { ...init, body: JSON.stringify(both) }));
  };

  // ---- which build is this -----------------------------------------------------
  const here = location.pathname.startsWith('/v/') ? decodeURIComponent(location.pathname.slice(3)) : 'latest';
  let own = '';   // read once the head is parsed: the name comes after this script
  const read = () => { try { return JSON.parse(localStorage.getItem('ab') || 'null') || {}; } catch { return {}; } };
  const pick = read();
  const go = id => { location.href = id === 'latest' ? '/' : '/v/' + encodeURIComponent(id); };
  const same = (a, b) => a === b || (a === 'latest' && b === own) || (b === 'latest' && a === own);

  const css = `
#versions { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line, #2a2b33); }
#versions h2 { margin: 0 0 10px; }
#versions .ab { display: grid; grid-template-columns: 22px 1fr; gap: 6px 8px; align-items: center; margin-bottom: 10px; }
#versions .ab b { font: 650 13px var(--sans, system-ui); text-align: center; border-radius: 5px; padding: 3px 0; background: #22232b; }
#versions .ab b.on { background: #ff1c30; color: #fff; }
#versions select { width: 100%; min-width: 0; height: 32px; color: inherit; background: #17181e; border: 1px solid var(--line, #2a2b33); border-radius: 7px; font: 500 12px var(--sans, system-ui); }
#versions .flip { width: 100%; }
#versions p { margin: 8px 0 0; color: var(--dim, #8d8f9f); font-size: 12px; line-height: 1.4; }
#version-badge { position: fixed; top: 14px; left: 16px; z-index: 50; padding: 6px 10px; border-radius: 7px; background: rgba(16,17,22,.85); color: #e8e9f0;
  font: 550 13px var(--sans, system-ui); pointer-events: none; transition: opacity .8s; }
#version-badge b { color: #ff4857; margin-right: 6px; }
#versions-float { position: fixed; top: 12px; right: 14px; z-index: 50; }
#versions-float #versions { position: static; margin: 8px 0 0; width: 300px; padding: 14px; background: #111217; border: 1px solid #2a2b33; border-radius: 12px; border-top: 1px solid #2a2b33; }`;

  function label(v) {
    if (!v) return '';
    const when = v.when ? new Date(v.when) : null;
    const time = when ? when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    return (time ? time + ' · ' : '') + (v.title || v.id);
  }

  function badge(letter, v) {
    const el = document.createElement('div');
    el.id = 'version-badge';
    el.innerHTML = (letter ? `<b>${letter}</b>` : '') ;
    el.append(label(v) || (here === 'latest' ? 'Latest build' : here));
    document.body.append(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2500);
    setTimeout(() => el.remove(), 3500);
  }

  async function build() {
    // Saved pages carry their own names too, so only the program's own page says which build is the latest.
    if (here === 'latest') localStorage.setItem('latestBuild', own = document.querySelector('meta[name=visualizer-version]')?.content || '');
    else own = localStorage.getItem('latestBuild') || '';
    let list = [];
    try { list = await send('/versions').then(r => (r.ok ? r.json() : [])); } catch { /* an older program: no versions */ }
    list = Array.isArray(list) ? list.slice().sort((x, y) => String(y.when).localeCompare(String(x.when))) : [];
    const byId = id => (id === 'latest' ? list.find(v => v.id === own) || { id: 'latest', title: 'Latest build' } : list.find(v => v.id === id));
    if (!pick.a || (pick.a !== 'latest' && !byId(pick.a))) pick.a = 'latest';
    if (!pick.b || (pick.b !== 'latest' && !byId(pick.b))) pick.b = (list.find(v => !same(v.id, 'latest')) || { id: 'latest' }).id;
    const save = () => localStorage.setItem('ab', JSON.stringify(pick));
    save();
    const showing = same(here, pick.a) ? 'A' : same(here, pick.b) ? 'B' : '';

    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const box = document.createElement('section');
    box.id = 'versions';
    box.innerHTML = `<h2>Versions (A/B test)</h2>
      <div class="ab"><b data-slot="a">A</b><select data-slot="a" aria-label="Version A"></select>
      <b data-slot="b">B</b><select data-slot="b" aria-label="Version B"></select></div>
      <button class="flip"></button>
      <p>Press <b>V</b> to flip between A and B. Your sliders carry over both ways. ${list.length} builds saved.</p>`;
    for (const select of box.querySelectorAll('select')) {
      const add = (id, text) => { const o = document.createElement('option'); o.value = id; o.textContent = text; select.append(o); };
      add('latest', 'Latest build' + (own ? ' · ' + label(byId('latest')) : ''));
      for (const v of list) if (v.id !== own) add(v.id, label(v));
      select.value = same(pick[select.dataset.slot], 'latest') ? 'latest' : pick[select.dataset.slot];
      select.onchange = () => {
        pick[select.dataset.slot] = select.value; save();
        if (select.dataset.slot === showing.toLowerCase() || !showing) go(select.value);
        else refresh();
      };
    }
    const flipButton = box.querySelector('.flip');
    const refresh = () => {
      for (const b of box.querySelectorAll('.ab b')) b.classList.toggle('on', b.dataset.slot === showing.toLowerCase());
      flipButton.textContent = showing === 'A' ? 'Switch to B' : showing === 'B' ? 'Switch to A' : 'Go to A';
    };
    const flip = () => go(showing === 'A' ? pick.b : pick.a);
    flipButton.onclick = flip;
    refresh();
    addEventListener('keydown', e => {
      if (e.key.toLowerCase() !== 'v' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      flip();
    });

    const panel = document.getElementById('look');
    if (panel) {
      // The page may fill its panel after a wait, which would wipe this out: put it back.
      panel.append(box);
      new MutationObserver(() => { if (box.parentNode !== panel) panel.append(box); }).observe(panel, { childList: true });
    }
    else {
      // A build without the Settings panel: a small button of its own.
      const wrap = document.createElement('div');
      wrap.id = 'versions-float';
      wrap.innerHTML = '<button>Versions</button>';
      box.hidden = true;
      wrap.append(box);
      wrap.querySelector('button').onclick = () => { box.hidden = !box.hidden; };
      document.body.append(wrap);
    }
    badge(showing, byId(here));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void build());
  else void build();
})();
