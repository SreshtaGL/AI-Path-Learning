/* AI Engineering Tracker
 * Plan comes from plan.json (static). Progress lives in progress.json in the repo:
 * - Everyone (friends included) reads the latest progress.json through the GitHub API.
 * - The owner edits after connecting a fine-grained token; each change is committed to progress.json.
 * - Every change is also cached in this browser, so a refresh never loses it, even before it is published.
 */
(() => {
  'use strict';

  const BRANCH = 'main';
  const PROGRESS_PATH = 'progress.json';
  const POLL_MS = 60000;
  const SAVE_DELAY_MS = 1200;
  const LS_TOKEN = 'tracker.token';
  const LS_REPO = 'tracker.repo';
  const LS_CACHE = 'tracker.cache.v1';
  const LS_LOCAL_EDIT = 'tracker.localEdit';

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  };

  const state = {
    plan: null,
    progress: null,
    sha: null,
    repo: null,
    editing: false,
    dirty: false,
    saving: false,
    saveTimer: null,
    openDay: null,
  };

  /* ---------- helpers ---------- */
  const blankProgress = () => ({ owner: '', now: { text: '', updatedAt: null }, done: {}, counters: { applications: 0, interviews: 0 }, notes: {}, updatedAt: null });

  function normalize(p) {
    const b = blankProgress();
    p = p && typeof p === 'object' ? p : {};
    return {
      owner: typeof p.owner === 'string' ? p.owner : '',
      now: { text: (p.now && p.now.text) || '', updatedAt: (p.now && p.now.updatedAt) || null },
      done: p.done && typeof p.done === 'object' ? p.done : b.done,
      counters: { applications: +((p.counters || {}).applications) || 0, interviews: +((p.counters || {}).interviews) || 0 },
      notes: p.notes && typeof p.notes === 'object' ? p.notes : {},
      updatedAt: p.updatedAt || null,
    };
  }

  function parseDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
  function todayISO() { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; }
  const fmtDay = (iso) => parseDate(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  function ago(ts) {
    if (!ts) return '';
    const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  // Renders text with [label](https://url) links safely (no innerHTML).
  function richText(text) {
    const frag = document.createDocumentFragment();
    const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(text.slice(last, m.index));
      const a = document.createElement('a');
      a.href = m[2]; a.textContent = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer';
      frag.append(a);
      last = re.lastIndex;
    }
    if (last < text.length) frag.append(text.slice(last));
    return frag;
  }
  const plainText = (text) => text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1');

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) n.append(k);
    return n;
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2600);
  }

  /* ---------- repo + GitHub API ---------- */
  function detectRepo() {
    const saved = store.get(LS_REPO);
    if (saved && /^[\w.-]+\/[\w.-]+$/.test(saved)) { const [owner, repo] = saved.split('/'); return { owner, repo }; }
    const m = location.hostname.match(/^([\w-]+)\.github\.io$/i);
    if (!m) return null;
    const seg = location.pathname.split('/').filter(Boolean)[0];
    return { owner: m[1], repo: seg && !seg.includes('.') ? seg : `${m[1]}.github.io` };
  }
  const token = () => store.get(LS_TOKEN);
  const apiUrl = () => `https://api.github.com/repos/${state.repo.owner}/${state.repo.repo}/contents/${PROGRESS_PATH}`;

  function b64ToUtf8(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function utf8ToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function fetchRemote() {
    if (state.repo) {
      const headers = { Accept: 'application/vnd.github+json' };
      if (token()) headers.Authorization = `Bearer ${token()}`;
      const r = await fetch(`${apiUrl()}?ref=${BRANCH}&t=${Date.now()}`, { headers, cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        state.sha = j.sha;
        return normalize(JSON.parse(b64ToUtf8(j.content)));
      }
    }
    // Fallback: the copy published with the site (may lag a minute behind the repo).
    const r = await fetch(`${PROGRESS_PATH}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('progress.json not found');
    return normalize(await r.json());
  }

  async function pushRemote() {
    if (!state.repo || !token()) return false;
    const body = JSON.stringify(state.progress, null, 2) + '\n';
    const put = async () => fetch(apiUrl(), {
      method: 'PUT',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `Progress update: ${state.progress.now.text || 'tasks'}`.slice(0, 120), content: utf8ToB64(body), sha: state.sha || undefined, branch: BRANCH }),
    });
    let r = await put();
    if (r.status === 409 || r.status === 422) {
      // Someone (or another tab) committed first: refresh the sha and write this device's version.
      const g = await fetch(`${apiUrl()}?ref=${BRANCH}&t=${Date.now()}`, { headers: { Authorization: `Bearer ${token()}`, Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (g.ok) { state.sha = (await g.json()).sha; r = await put(); }
    }
    if (r.status === 401 || r.status === 403) throw new Error('auth');
    if (!r.ok) throw new Error(`save failed (${r.status})`);
    state.sha = (await r.json()).content.sha;
    return true;
  }

  /* ---------- cache + saving ---------- */
  function writeCache() { store.set(LS_CACHE, JSON.stringify({ progress: state.progress, dirty: state.dirty, sha: state.sha })); }
  function readCache() { try { return JSON.parse(store.get(LS_CACHE) || 'null'); } catch { return null; } }

  function change(mutator) {
    mutator(state.progress);
    state.progress.updatedAt = new Date().toISOString();
    state.dirty = true;
    writeCache();
    render();
    scheduleSave();
  }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    if (!token() || !state.repo) { setSync(); return; }
    state.saveTimer = setTimeout(save, SAVE_DELAY_MS);
    setSync();
  }

  async function save() {
    state.saveTimer = null;
    if (state.saving) { scheduleSave(); return; }
    state.saving = true; setSync();
    try {
      if (await pushRemote()) { state.dirty = false; writeCache(); }
    } catch (e) {
      toast(e.message === 'auth' ? 'GitHub rejected the token. Reconnect it from Edit.' : 'Could not publish. Your changes are kept on this device.');
    } finally {
      state.saving = false; setSync();
    }
  }

  function setSync() {
    const s = $('sync');
    s.className = 'pill';
    if (state.saving || (state.saveTimer && state.dirty && token())) { s.textContent = 'Saving…'; s.classList.add('busy'); return; }
    if (state.dirty && (!token() || !state.repo)) { s.textContent = 'Saved on this device only'; s.classList.add('warn'); return; }
    if (state.dirty) { s.textContent = 'Not published yet'; s.classList.add('warn'); return; }
    if (state.editing) { s.textContent = 'Published'; s.classList.add('ok'); return; }
    s.textContent = state.repo ? 'Live · refreshes every minute' : 'Preview';
  }

  /* ---------- derived numbers ---------- */
  const isDone = (id) => Boolean(state.progress.done[id]);
  function dayStats(day) {
    const done = day.tasks.filter((t) => isDone(t.id)).length;
    return { done, total: day.tasks.length, pct: Math.round((done / day.tasks.length) * 100) };
  }
  function dayStatus(day) {
    const { done, total } = dayStats(day);
    const t = todayISO();
    if (done === total) return 'done';
    if (day.date === t) return 'today';
    if (day.date < t) return 'behind';
    return done > 0 ? 'partial' : 'upcoming';
  }
  function currentDayIndex() {
    const t = todayISO(), days = state.plan.days;
    if (t < days[0].date) return -1;
    if (t > days[days.length - 1].date) return days.length;
    return days.findIndex((d) => d.date === t);
  }
  function nextOpenTask() {
    for (const d of state.plan.days) for (const t of d.tasks) if (!isDone(t.id)) return { d, t };
    return null;
  }

  /* ---------- rendering ---------- */
  function render() {
    renderHeader();
    renderNow();
    renderStats();
    renderBoard();
    if (state.openDay != null) renderDrawer();
    setSync();
  }

  function renderHeader() {
    const p = state.plan;
    const who = state.progress.owner ? `${state.progress.owner}'s ` : '';
    $('title').textContent = `${who}AI Engineering Tracker`;
    document.title = $('title').textContent;
    const i = currentDayIndex();
    const where = i < 0 ? `Starts ${fmtDay(p.start)}` : i >= p.days.length ? 'Plan complete' : `Day ${i + 1} of ${p.days.length}`;
    $('subtitle').textContent = `${fmtDay(p.start)} → ${fmtDay(p.end)} · ${where}`;
    $('editBtn').textContent = state.editing ? 'Done editing' : 'Edit';
    $('updated').textContent = state.progress.updatedAt ? `Last update ${ago(state.progress.updatedAt)}` : '';
    const c = $('courses'); c.replaceChildren('Courses: ');
    p.courses.forEach((x, k) => { if (k) c.append(' · '); c.append(el('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.name)); });
  }

  function renderNow() {
    const n = state.progress.now;
    $('nowText').textContent = n.text || 'Nothing set yet';
    $('nowTime').textContent = n.updatedAt ? `· updated ${ago(n.updatedAt)}` : '';
    $('nowForm').hidden = !state.editing;
    if (state.editing && document.activeElement !== $('nowInput')) $('nowInput').value = n.text || '';
  }

  function stat(label, value, sub, bar, extra) {
    return el('div', { class: 'card stat' },
      el('span', { class: 'label' }, label),
      extra || el('span', { class: 'value' }, value),
      sub ? el('span', { class: 'sub' }, sub) : null,
      bar != null ? el('div', { class: `progress${bar >= 100 ? ' green' : ''}` }, el('span', { style: `width:${Math.min(100, bar)}%` })) : null);
  }

  function counter(key, label) {
    const v = state.progress.counters[key];
    const box = el('div', { class: 'counter' });
    if (state.editing) box.append(el('button', { class: 'btn ghost', type: 'button', 'aria-label': `Decrease ${label}`, onclick: () => change((p) => { p.counters[key] = Math.max(0, p.counters[key] - 1); }) }, '−'));
    box.append(el('span', { class: 'value' }, String(v)));
    if (state.editing) box.append(el('button', { class: 'btn ghost', type: 'button', 'aria-label': `Increase ${label}`, onclick: () => change((p) => { p.counters[key] += 1; }) }, '+'));
    return stat(label, null, null, null, box);
  }

  function renderStats() {
    const days = state.plan.days;
    const all = days.flatMap((d) => d.tasks);
    const doneAll = all.filter((t) => isDone(t.id)).length;
    const course = all.filter((t) => t.kind === 'Course');
    const courseDone = course.filter((t) => isDone(t.id)).length;
    const build = all.filter((t) => t.kind === 'Build');
    const buildDone = build.filter((t) => isDone(t.id)).length;
    const daysDone = days.filter((d) => dayStats(d).done === d.tasks.length).length;
    const i = currentDayIndex();
    const expected = i < 0 ? 0 : Math.min(days.length, i + 1);
    const behind = days.slice(0, Math.max(0, Math.min(days.length, i))).filter((d) => dayStats(d).done < d.tasks.length).length;
    const overall = Math.round((doneAll / all.length) * 100);
    $('stats').replaceChildren(
      stat('Overall', `${overall}%`, `${doneAll} of ${all.length} tasks`, overall),
      stat('Days complete', `${daysDone}/${days.length}`, behind ? `${behind} earlier day${behind > 1 ? 's' : ''} still open` : (expected ? 'On track' : 'Not started yet'), (daysDone / days.length) * 100),
      stat('Course lessons', `${courseDone}/${course.length}`, 'Core Track + Agentic Track', (courseDone / course.length) * 100),
      stat('Build tasks', `${buildDone}/${build.length}`, 'Project 1 + Project 2', (buildDone / build.length) * 100),
      counter('applications', 'Applications sent'),
      counter('interviews', 'Interviews'),
    );
  }

  function renderBoard() {
    const board = $('board');
    board.replaceChildren(...state.plan.weeks.map((w) => {
      const days = state.plan.days.filter((d) => d.week === w.n);
      const tasks = days.flatMap((d) => d.tasks);
      const pct = Math.round((tasks.filter((t) => isDone(t.id)).length / tasks.length) * 100);
      const col = el('div', { class: 'card col' },
        el('div', { class: 'col-head' },
          el('span', { class: 'wk' }, `Week ${w.n} · ${w.project}`),
          el('h3', {}, w.title),
          el('span', { class: 'goal' }, w.goal),
          el('div', { class: 'row' }, el('span', {}, `${fmtDay(days[0].date)} – ${fmtDay(days[days.length - 1].date)}`), el('span', {}, `${pct}%`)),
          el('div', { class: `progress${pct >= 100 ? ' green' : ''}` }, el('span', { style: `width:${pct}%` }))));
      days.forEach((d) => {
        const st = dayStatus(d), s = dayStats(d);
        const label = { done: 'Done', today: 'Today', behind: 'Behind', partial: 'Started', upcoming: '' }[st];
        col.append(el('button', { class: `day ${st}`, type: 'button', onclick: () => openDrawer(d.n), 'aria-label': `Day ${d.n}, ${d.title}, ${s.done} of ${s.total} done` },
          el('div', { class: 'day-top' }, el('span', {}, `Day ${d.n} · ${fmtDay(d.date)}`), label ? el('span', { class: 'tag' }, label) : null),
          el('div', { class: 'day-title' }, d.title),
          el('div', { class: `progress${s.pct >= 100 ? ' green' : ''}` }, el('span', { style: `width:${s.pct}%` }))));
      });
      return col;
    }));
  }

  /* ---------- drawer ---------- */
  function openDrawer(n) {
    state.openDay = n;
    state.lastFocus = document.activeElement;
    $('drawer').hidden = false; $('drawerBackdrop').hidden = false;
    renderDrawer();
    $('drawerClose').focus();
  }
  function closeDrawer() {
    state.openDay = null;
    $('drawer').hidden = true; $('drawerBackdrop').hidden = true;
    if (state.lastFocus) state.lastFocus.focus();
  }

  function renderDrawer() {
    const d = state.plan.days.find((x) => x.n === state.openDay);
    if (!d) return;
    const s = dayStats(d);
    $('drawerMeta').textContent = `Day ${d.n} · ${fmtDay(d.date)} · Week ${d.week} · ${s.done} of ${s.total} done`;
    $('drawerTitle').textContent = d.title;
    $('drawerBar').style.width = `${s.pct}%`;
    $('drawerBar').parentElement.className = `progress${s.pct >= 100 ? ' green' : ''}`;

    const groups = [];
    const byKind = (kinds) => d.tasks.filter((t) => kinds.includes(t.kind));
    const course = byKind(['Course']), build = byKind(['Build']), side = byKind(['Job search', 'Interview', 'Review']);
    const taskRow = (t) => {
      const done = isDone(t.id);
      const box = el('input', { type: 'checkbox', checked: done, disabled: !state.editing, 'aria-label': plainText(t.text) });
      box.addEventListener('change', () => change((p) => { if (box.checked) p.done[t.id] = new Date().toISOString(); else delete p.done[t.id]; }));
      return el('label', { class: `task${done ? ' is-done' : ''}` }, box, el('span', { class: 't' }, richText(t.text)), done ? el('span', { class: 'when' }, ago(state.progress.done[t.id])) : null);
    };
    groups.push(el('div', { class: 'group' }, el('h3', {}, 'Course · 4.5 h'), ...course.map(taskRow)));
    groups.push(el('div', { class: 'group' }, el('h3', {}, 'Build · 5 h'), ...build.map(taskRow)));
    if (side.length) groups.push(el('div', { class: 'group' }, el('h3', {}, `${side[0].kind} · 30 min`), ...side.map(taskRow)));
    if (d.refs) groups.push(el('div', { class: 'group' }, el('h3', {}, 'Reference while building'), el('div', { class: 'refs' }, richText(d.refs))));

    const note = state.progress.notes[d.n] || '';
    if (state.editing) {
      const ta = el('textarea', { 'aria-label': 'Notes for this day', placeholder: 'What you built, what broke, what you learned…' });
      ta.value = note;
      ta.addEventListener('input', () => { clearTimeout(ta._t); ta._t = setTimeout(() => change((p) => { if (ta.value.trim()) p.notes[d.n] = ta.value; else delete p.notes[d.n]; }), 600); });
      groups.push(el('div', { class: 'group' }, el('h3', {}, 'Notes'), ta));
    } else if (note) {
      groups.push(el('div', { class: 'group' }, el('h3', {}, 'Notes'), el('div', { class: 'notes-view' }, note)));
    }
    if (!state.editing) groups.push(el('p', { class: 'small muted' }, 'View only. Choose Edit at the top to tick tasks.'));

    // Keep the textarea (and its cursor) if the user is typing in it.
    if ($('drawerBody').contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
    $('drawerBody').replaceChildren(...groups);
  }

  /* ---------- edit mode ---------- */
  function startEditing() {
    if (token() && state.repo) { state.editing = true; render(); toast('Editing. Changes publish automatically.'); return; }
    if (store.get(LS_LOCAL_EDIT) === '1') { state.editing = true; render(); toast('Editing on this device only. Connect a token to publish.'); return; }
    $('repoInput').value = state.repo ? `${state.repo.owner}/${state.repo.repo}` : '';
    $('tokenInput').value = '';
    $('tokenDialog').showModal();
  }

  function bindEvents() {
    $('editBtn').addEventListener('click', () => {
      if (state.editing) { state.editing = false; if (state.dirty) save(); render(); return; }
      startEditing();
    });
    $('tokenForm').addEventListener('submit', async (e) => {
      if (e.submitter && e.submitter.value === 'cancel') return;
      const tk = $('tokenInput').value.trim(), rp = $('repoInput').value.trim();
      if (!tk || !/^[\w.-]+\/[\w.-]+$/.test(rp)) { e.preventDefault(); toast('Enter a token and the repo as owner/name.'); return; }
      store.set(LS_TOKEN, tk); store.set(LS_REPO, rp);
      state.repo = detectRepo();
      try {
        const remote = await fetchRemote();
        if (!state.dirty) state.progress = remote;
        state.editing = true; render(); toast('Connected. Changes publish automatically.');
        if (state.dirty) save();
      } catch {
        toast('Could not read the repo with that token. Check the repo name and permissions.');
      }
    });
    $('localOnly').addEventListener('click', () => {
      store.set(LS_LOCAL_EDIT, '1');
      $('tokenDialog').close();
      state.editing = true; render();
      toast('Editing on this device only. Connect a token later to publish.');
    });
    $('nowForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('nowInput').value.trim();
      change((p) => { p.now = { text: v, updatedAt: new Date().toISOString() }; });
      toast('Status updated');
    });
    $('nowSuggest').addEventListener('click', () => {
      const n = nextOpenTask();
      if (!n) { $('nowInput').value = 'All 28 days done!'; return; }
      $('nowInput').value = `Day ${n.d.n} (${n.d.title}): ${plainText(n.t.text)}`.slice(0, 160);
      $('nowInput').focus();
    });
    $('shareBtn').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(location.href.split('#')[0]); toast('Link copied'); }
      catch { toast(location.href.split('#')[0]); }
    });
    $('drawerClose').addEventListener('click', closeDrawer);
    $('drawerBackdrop').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.openDay != null) closeDrawer(); });
    window.addEventListener('beforeunload', (e) => { if (state.dirty && token() && state.repo) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ---------- polling for viewers ---------- */
  async function poll() {
    if (state.editing || state.dirty || document.hidden) return;
    try {
      const remote = await fetchRemote();
      if (remote.updatedAt !== state.progress.updatedAt) { state.progress = remote; writeCache(); render(); }
    } catch { /* keep showing what we have */ }
  }

  /* ---------- boot ---------- */
  async function boot() {
    bindEvents();
    state.repo = detectRepo();
    try {
      state.plan = await (await fetch(`plan.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    } catch {
      document.querySelector('main').replaceChildren(el('p', { class: 'card stat' }, 'Could not load plan.json.'));
      return;
    }
    const cached = readCache();
    let remote = null;
    try { remote = await fetchRemote(); } catch { /* offline or not published yet */ }
    if (cached && cached.dirty) {
      // Unpublished edits from this device win, so nothing is lost on refresh.
      state.progress = normalize(cached.progress); state.dirty = true;
      if (cached.sha && !state.sha) state.sha = cached.sha;
    } else if (remote) {
      state.progress = remote;
    } else if (cached) {
      state.progress = normalize(cached.progress);
    } else {
      state.progress = blankProgress();
    }
    writeCache();
    render();
    if (state.dirty && token()) scheduleSave();
    setInterval(poll, POLL_MS);
    setInterval(() => { renderHeader(); renderNow(); }, 30000);
  }

  boot();
})();
