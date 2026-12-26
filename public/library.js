// Watch library screen. Self-contained: talks to /api/library and /api/tmdb.
(() => {
  const KEY = 'tvos_library_pass';
  const LABELS = { watchlist: 'Watchlist', watching: 'Watching', watched: 'Watched' };
  let items = [], tab = 'watched', resumeVideo = false;

  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids.filter(Boolean));
    return n;
  };
  const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const pass = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };

  async function api(path, options = {}) {
    const res = await fetch(path, { ...options, headers: { 'content-type': 'application/json', authorization: `Bearer ${encodeURIComponent(pass())}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status });
    return body;
  }

  const root = el('div', { className: 'lib', id: 'library' });
  root.innerHTML = `
    <div class="lib-card" role="dialog" aria-label="Library">
      <div class="lib-head">
        <h2>Library</h2>
        <div class="lib-actions">
          <button class="btn" data-act="import">Import</button>
          <button class="btn" data-act="export">Export</button>
          <button class="btn" data-act="lock">Lock</button>
          <button class="btn" data-act="close">Close</button>
        </div>
      </div>
      <p class="lib-msg" role="status"></p>
      <form class="lib-lock">
        <input class="text-input" type="password" name="pass" placeholder="Library passcode" autocomplete="current-password" required>
        <button class="btn primary">Unlock</button>
      </form>
      <div class="lib-body">
        <form class="lib-add">
          <input class="text-input" name="q" placeholder="Add a movie or show…" autocomplete="off" required>
          <select class="select" name="type"><option value="movie">Movie</option><option value="tv">Show</option></select>
          <button class="btn primary">Search</button>
        </form>
        <div class="lib-results"></div>
        <div class="lib-filters">
          <div class="lib-tabs"></div>
          <input class="text-input" data-f="q" placeholder="Filter titles">
          <select class="select" data-f="type"><option value="">Movies and shows</option><option value="movie">Movies</option><option value="tv">Shows</option></select>
          <select class="select" data-f="genre"></select>
          <select class="select" data-f="year"></select>
          <select class="select" data-f="rating"><option value="0">Any rating</option><option value="9">9+</option><option value="8">8+</option><option value="7">7+</option><option value="5">5+</option></select>
        </div>
        <div class="lib-grid"></div>
      </div>
      <input type="file" accept=".json,.csv" multiple hidden>
      <p class="lib-credit">This product uses the <a href="https://www.themoviedb.org/" target="_blank" rel="noopener">TMDB</a> API but is not endorsed or certified by TMDB.</p>
    </div>`;
  document.body.append(root);

  const q = s => root.querySelector(s);
  const filter = name => q(`[data-f="${name}"]`).value;
  const say = (text = '', bad = false) => { q('.lib-msg').textContent = text; q('.lib-msg').classList.toggle('bad', bad); };
  const setLocked = on => root.classList.toggle('locked', on);
  function fail(err) {
    if (err.status === 401) { setLocked(true); }
    say(err.message, true);
  }

  async function load() {
    if (!pass()) { setLocked(true); return; }
    try {
      say('Loading…');
      items = (await api('/api/library')).items;
      setLocked(false); say(); render();
    } catch (err) { setLocked(true); say(err.message, true); }
  }

  async function save(item) {
    try {
      const [saved] = (await api('/api/library', { method: 'POST', body: JSON.stringify({ items: [item] }) })).items;
      items = [saved, ...items.filter(i => i.id !== saved.id)];
      say(); render();
    } catch (err) { fail(err); }
  }

  async function remove(item) {
    if (!confirm(`Remove "${item.title}" from your library?`)) return;
    try {
      await api(`/api/library?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      items = items.filter(i => i.id !== item.id);
      render();
    } catch (err) { fail(err); }
  }

  async function details(item) {
    const m = item.id.match(/^tmdb:(movie|tv):(\d+)$/);
    if (!m) return item;
    try { return { ...item, ...(await api(`/api/tmdb/${m[1]}/${m[2]}`)) }; } catch { return item; }
  }

  function nextEpisode(item) {
    const next = { ...item, status: 'watching', season: item.season || 1, episode: item.episode + 1 };
    const current = item.seasons.find(s => s.n === next.season);
    if (current && next.episode > current.count) {
      if (item.seasons.some(s => s.n === next.season + 1)) { next.season++; next.episode = 1; }
      else { next.episode = current.count; next.status = 'watched'; next.watchedOn = today(); }
    }
    save(next);
  }

  function options(select, label, values) {
    const keep = select.value;
    select.replaceChildren(el('option', { value: '', textContent: label }), ...values.map(v => el('option', { value: v, textContent: v })));
    select.value = values.includes(keep) ? keep : '';
  }

  function card(item) {
    const status = el('select', { className: 'select', ariaLabel: 'Status' },
      ...Object.entries(LABELS).map(([value, textContent]) => el('option', { value, textContent })));
    status.value = item.status;
    status.onchange = () => save({ ...item, status: status.value, watchedOn: status.value === 'watched' ? item.watchedOn || today() : item.watchedOn });

    const rating = el('select', { className: 'select', ariaLabel: 'Your rating' }, el('option', { value: 0, textContent: 'Rate' }),
      ...Array.from({ length: 10 }, (_, i) => el('option', { value: 10 - i, textContent: `${10 - i}/10` })));
    rating.value = item.rating;
    rating.onchange = () => save({ ...item, rating: Number(rating.value) });

    const date = el('input', { className: 'text-input', type: 'date', value: item.watchedOn, ariaLabel: 'Date watched' });
    date.onchange = () => save({ ...item, watchedOn: date.value });

    const note = el('textarea', { className: 'text-input', rows: 2, placeholder: 'Note', value: item.note });
    note.onchange = () => save({ ...item, note: note.value });

    let progress = null;
    if (item.type === 'tv') {
      const number = (field, label) => {
        const input = el('input', { className: 'text-input', type: 'number', min: 0, value: item[field], ariaLabel: label });
        input.onchange = () => save({ ...item, [field]: Number(input.value) });
        return el('label', {}, label, input);
      };
      progress = el('div', { className: 'lib-row' }, number('season', 'S'), number('episode', 'E'),
        el('button', { className: 'btn', textContent: 'Watched next', onclick: () => nextEpisode(item) }));
    }

    return el('article', { className: 'lib-item' },
      item.poster ? el('img', { src: item.poster, alt: '', loading: 'lazy' }) : el('div', { className: 'lib-noposter', textContent: item.title.slice(0, 1) }),
      el('div', { className: 'lib-info' },
        el('h3', { textContent: item.title, title: item.overview }),
        el('small', { textContent: [item.year, item.type === 'tv' ? 'Show' : 'Movie', ...item.genres.slice(0, 2)].filter(Boolean).join(' · ') }),
        el('div', { className: 'lib-row' }, status, rating),
        progress, date, note,
        el('button', { className: 'btn danger', textContent: 'Remove', onclick: () => remove(item) })));
  }

  function render() {
    q('.lib-tabs').replaceChildren(...Object.entries(LABELS).map(([key, label]) => el('button', {
      className: `pill${key === tab ? ' active' : ''}`,
      textContent: `${label} ${items.filter(i => i.status === key).length}`,
      onclick: () => { tab = key; render(); },
    })));
    options(q('[data-f="genre"]'), 'All genres', [...new Set(items.flatMap(i => i.genres))].sort());
    options(q('[data-f="year"]'), 'Any release year', [...new Set(items.map(i => i.year).filter(Boolean))].sort().reverse());
    const text = filter('q').toLowerCase();
    const shown = items.filter(i => i.status === tab
      && (!text || i.title.toLowerCase().includes(text))
      && (!filter('type') || i.type === filter('type'))
      && (!filter('genre') || i.genres.includes(filter('genre')))
      && (!filter('year') || i.year === filter('year'))
      && i.rating >= Number(filter('rating')))
      .sort((a, b) => tab === 'watched' ? b.watchedOn.localeCompare(a.watchedOn) : b.added - a.added);
    q('.lib-grid').replaceChildren(...(shown.length ? shown.map(card) : [el('p', { className: 'lib-empty', textContent: 'Nothing here yet.' })]));
  }

  const fresh = found => ({ genres: [], seasons: [], season: 0, episode: 0, rating: 0, note: '', watchedOn: '', added: Date.now(), ...found });

  async function addFound(found, status) {
    const existing = items.find(i => i.id === found.id);
    tab = status;
    if (existing) { await save({ ...existing, status }); }
    else await save(await details(fresh({ ...found, status, watchedOn: status === 'watched' ? today() : '' })));
    q('.lib-results').replaceChildren();
    q('.lib-add').reset();
  }

  q('.lib-add').onsubmit = async e => {
    e.preventDefault();
    const title = e.target.q.value.trim();
    const manual = { id: `manual:${crypto.randomUUID()}`, type: e.target.type.value, title, year: '', poster: '', overview: '' };
    let results = [];
    try { say('Searching…'); results = (await api(`/api/tmdb/search?q=${encodeURIComponent(title)}`)).results; say(); }
    catch (err) { if (err.status === 401) return fail(err); say(err.message, true); }
    q('.lib-results').replaceChildren(...[...results, { ...manual, manual: true }].map(found => {
      const { manual: typed, ...data } = found;
      return el('div', { className: 'lib-result' },
        el('span', { textContent: typed ? `Add "${data.title}" as typed` : `${data.title} (${data.year || '?'}) · ${data.type === 'tv' ? 'Show' : 'Movie'}` }),
        ...Object.entries(LABELS).map(([status, label]) => el('button', { className: 'btn', textContent: label, onclick: () => addFound(data, status) })));
    }));
  };

  // ---------- Import / export ----------
  function parseCSV(text) {
    const rows = [[]];
    let cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
      else if (c === '"') quoted = true;
      else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
      else if (c === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
      else cell += c;
    }
    rows.at(-1).push(cell);
    const head = rows.shift().map(h => h.trim().toLowerCase());
    return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
  }

  // Google's export layout is not documented here, so look for title-like fields at any depth.
  function findTitles(node, out = []) {
    if (Array.isArray(node)) node.forEach(n => findTitles(n, out));
    else if (node && typeof node === 'object') {
      const title = node.title || node.name || node.query;
      if (typeof title === 'string' && title.trim()) out.push(title.trim());
      else Object.values(node).forEach(n => findTitles(n, out));
    }
    return out;
  }

  async function upload(list) {
    for (let i = 0; i < list.length; i += 100) {
      await api('/api/library', { method: 'POST', body: JSON.stringify({ items: list.slice(i, i + 100) }) });
    }
  }

  async function importFiles(files) {
    try {
      for (const file of files) {
        const text = await file.text();
        const data = file.name.toLowerCase().endsWith('.csv') ? parseCSV(text) : JSON.parse(text);
        if (data?.app === 'tvos-library') { await upload(data.items); continue; }
        const titles = [...new Set(findTitles(data))];
        if (!titles.length) { say(`No titles found in ${file.name}.`, true); continue; }
        const status = /watched/i.test(file.name) ? 'watched' : 'watchlist';
        if (!confirm(`Add ${titles.length} titles from ${file.name} to ${LABELS[status]}?\n\nFirst few:\n${titles.slice(0, 5).join('\n')}`)) continue;
        const have = new Set(items.flatMap(i => [i.id, i.title.toLowerCase()]));
        const batch = [];
        let searchOn = true;
        for (const [n, title] of titles.entries()) {
          say(`Matching ${n + 1} of ${titles.length}…`);
          let found = null;
          if (searchOn) {
            try { found = (await api(`/api/tmdb/search?q=${encodeURIComponent(title)}`)).results[0] || null; }
            catch (err) { if (err.status === 401) throw err; if (err.status === 503) searchOn = false; }
          }
          const base = found || { id: `manual:${title.toLowerCase()}`.slice(0, 120), type: 'movie', title, year: '', poster: '', overview: '' };
          if (have.has(base.id) || have.has(base.title.toLowerCase())) continue;
          have.add(base.id);
          // No date: the export is not assumed to say when you watched it.
          batch.push(await details(fresh({ ...base, status })));
          if (batch.length === 25) await upload(batch.splice(0));
        }
        if (batch.length) await upload(batch);
      }
      await load();
      say('Import finished. Check the matches: the top search result is not always the right title.');
    } catch (err) { fail(err); }
  }

  function exportLibrary() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ app: 'tvos-library', version: 1, items }, null, 2)], { type: 'application/json' }));
    el('a', { href: url, download: `library-${today()}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- Open / close ----------
  const video = () => document.getElementById('preview-video');
  function open() {
    resumeVideo = !video().paused;
    video().pause();
    root.classList.add('open');
    load();
  }
  function close() {
    root.classList.remove('open');
    if (resumeVideo) video().play().catch(() => {});
  }

  q('.lib-lock').onsubmit = e => {
    e.preventDefault();
    try { localStorage.setItem(KEY, e.target.pass.value); } catch {}
    e.target.reset();
    load();
  };
  q('.lib-actions').onclick = e => {
    const act = e.target.dataset.act;
    if (act === 'close') close();
    if (act === 'export') exportLibrary();
    if (act === 'import') q('input[type=file]').click();
    if (act === 'lock') { try { localStorage.removeItem(KEY); } catch {} items = []; render(); setLocked(true); say('Locked.'); }
  };
  q('input[type=file]').onchange = e => { importFiles([...e.target.files]).then(() => { e.target.value = ''; }); };
  root.querySelectorAll('[data-f]').forEach(f => f.addEventListener('input', render));
  root.addEventListener('click', e => { if (e.target === root) close(); });
  // Keep the player's shortcuts from firing while the library is open.
  window.addEventListener('keydown', e => {
    if (!root.classList.contains('open')) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') close();
  }, true);
  document.getElementById('btn-open-library').addEventListener('click', open);
})();
