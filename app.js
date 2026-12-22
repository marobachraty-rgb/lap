'use strict';

/* ---------- Small helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const round = n => Math.round(n * 100) / 100;
const fmt = n => round(n).toLocaleString('en-GB', { maximumFractionDigits: 2 });
const plain = n => String(round(n));      // for input fields: '5,000' would be read back as 5
const toNum = s => { const n = parseFloat(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) && n >= 0 ? round(n) : null; };
const withUnit = (n, unit) => fmt(n) + (unit ? ' ' + unit : '');

/* Dates are local 'YYYY-MM-DD' strings, so time zones and DST can't shift a day. */
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return iso(d); };
const today = () => iso(new Date());
const monday = s => addDays(s, -((toDate(s).getDay() + 6) % 7));
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const dateText = (s, opt) => toDate(s).toLocaleDateString('en-GB', opt);
const short = s => dateText(s, s.slice(0, 4) === today().slice(0, 4) ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
const isDay = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s);

const ICON = {
  today: '<path d="M4 12.5l5 5L20 6.5"/>',
  board: '<rect x="3" y="3" width="8" height="18" rx="1.5"/><rect x="14" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  progress: '<path d="M4 20V11M10 20V5M16 20v-7M22 20H2"/>',
  review: '<path d="M4 5h16M4 10h16M4 15h9M4 20h6"/>',
  gear: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
  left: '<path d="M15 5l-7 7 7 7"/>', right: '<path d="M9 5l7 7-7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', check: '<path d="M5 12.5l4.5 4.5L19 7"/>'
};
const icon = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

/* ---------- Storage: IndexedDB on this device, nothing is sent anywhere ---------- */
const store = {
  db: null,
  open() {
    return new Promise(done => {
      const timer = setTimeout(() => done(false), 5000);
      const end = ok => { clearTimeout(timer); done(ok); };
      try {
        const req = indexedDB.open('lap', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => { store.db = req.result; end(true); };
        req.onerror = req.onblocked = () => end(false);
      } catch { end(false); }
    });
  },
  run(mode, fn) {
    return new Promise((res, rej) => {
      const tx = store.db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(req && req.result);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  },
  get: k => store.run('readonly', s => s.get(k)),
  put: (k, v) => store.run('readwrite', s => s.put(v, k))
};

/* ---------- State ---------- */
const fresh = () => ({
  v: 1,
  metrics: [
    { id: 'focus', name: 'Focus', unit: 'h', step: 0.5, target: 15 },
    { id: 'tasks', name: 'Tasks finished', unit: '', step: 1, target: 20 },
    { id: 'workouts', name: 'Workouts', unit: '', step: 1, target: 4 }
  ],
  days: {}, goals: [], reviews: {}, lastBackup: null
});

let state = fresh(), photos = {}, real = null;       // `real` holds your own data while the example is open
let canSave = false, example = false;
let tab = 'today', day = today(), week = monday(today()), range = 8;
let picked = {}, sheetView = null, formPhoto, editingStep = null, knownToday = today();

async function save(withPhotos) {
  if (example || !canSave) return;
  const write = async () => {
    const own = example ? real : { state, photos };     // the example may open while a save is still running
    await store.put('state', JSON.stringify(own.state));
    if (withPhotos) await store.put('photos', JSON.stringify(own.photos));
  };
  try {
    await write().catch(async err => {
      // iOS can close the database while Lap is in the background: reconnect once and save the latest data
      if (err?.name === 'QuotaExceededError' || !await store.open()) throw err;
      await write();
    });
  } catch {
    toast("Couldn't save. Free up space on your phone, then try again.");
  }
}

/* Backups may be edited by hand or come from an older version, so everything is checked on the way in. */
function clean(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.metrics) || !raw.days || typeof raw.days !== 'object') throw new Error('format');
  const str = (v, max = 4000) => typeof v === 'string' ? v.slice(0, max) : '';
  const num = (v, d) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
  const out = { v: 1, metrics: [], days: {}, goals: [], reviews: {}, lastBackup: isDay(raw.lastBackup) ? raw.lastBackup : null };
  for (const m of raw.metrics) if (m && m.id) out.metrics.push({ id: str(m.id, 40), name: str(m.name, 40) || 'Unnamed', unit: str(m.unit, 10), step: num(m.step, 1) || 1, target: num(m.target, 1) || 1, ...(m.archived ? { archived: true } : {}) });
  for (const [k, d] of Object.entries(raw.days)) if (isDay(k) && d) {
    const m = {};
    for (const [id, v] of Object.entries(d.m || {})) if (out.metrics.some(x => x.id === id) && num(v, null) !== null) m[id] = v;
    out.days[k] = { m, note: str(d.note) };
  }
  for (const g of Array.isArray(raw.goals) ? raw.goals : []) if (g && g.id) out.goals.push({
    id: str(g.id, 40), title: str(g.title, 200) || 'Untitled', why: str(g.why), due: isDay(g.due) ? g.due : '',
    mode: ['steps', 'number'].includes(g.mode) || out.metrics.some(m => 'm:' + m.id === g.mode) ? g.mode : 'steps',
    current: num(g.current, 0), target: num(g.target, 0), unit: str(g.unit, 10), created: isDay(g.created) ? g.created : today(),
    steps: (Array.isArray(g.steps) ? g.steps : []).filter(s => s && s.id).map(s => ({ id: str(s.id, 40), text: str(s.text, 300), due: isDay(s.due) ? s.due : '', done: isDay(s.done) ? s.done : null }))
  });
  for (const [k, r] of Object.entries(raw.reviews || {})) if (isDay(k) && r) out.reviews[k] = { worked: str(r.worked), blocked: str(r.blocked), change: str(r.change) };
  return out;
}
const cleanPhotos = p => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => typeof v === 'string' && /^data:image\//.test(v)));

/* ---------- Sums ---------- */
const metrics = () => state.metrics.filter(m => !m.archived);
const valueOn = (d, id) => state.days[d]?.m[id];
const weekSum = (mon, id) => { let t = 0; for (let i = 0; i < 7; i++) t += valueOn(addDays(mon, i), id) || 0; return round(t); };
const loggedDays = mon => { let n = 0; for (let i = 0; i < 7; i++) if (Object.keys(state.days[addDays(mon, i)]?.m || {}).length) n++; return n; };
const firstLog = () => Object.keys(state.days).filter(d => Object.keys(state.days[d].m).length).sort()[0] || null;

function goalProgress(g) {
  if (g.mode === 'steps') {
    const done = g.steps.filter(s => s.done).length, all = g.steps.length;
    return { p: all ? done / all : 0, text: all ? `${done} of ${all} steps` : 'No steps yet' };
  }
  let cur = g.current, unit = g.unit;
  if (g.mode.startsWith('m:')) {
    const m = state.metrics.find(x => 'm:' + x.id === g.mode);
    unit = m ? m.unit || m.name.toLowerCase() : '';
    cur = round(Object.entries(state.days).reduce((t, [d, v]) => t + (d >= g.created && m ? v.m[m.id] || 0 : 0), 0));
  }
  return { p: g.target > 0 ? Math.min(1, cur / g.target) : 0, text: `${fmt(cur)} of ${withUnit(g.target, unit)}` };
}
const pct = p => p >= 1 ? 100 : Math.min(99, Math.round(p * 100));

/* ---------- Views ---------- */
const view = $('#view'), sheet = $('#sheet');
sheet.innerHTML = '<div id="sheet-in" tabindex="-1" autofocus></div>';
const sheetIn = $('#sheet-in');

function render() {
  $('#tabs').innerHTML = [['today', 'Today'], ['board', 'Board'], ['progress', 'Progress'], ['review', 'Review']]
    .map(([id, name]) => `<button data-act="tab" data-id="${id}" ${tab === id ? 'aria-current="page"' : ''}>${icon(id)}${name}</button>`).join('');
  $('#banner').innerHTML = banner();
  view.innerHTML = { today: viewToday, board: viewBoard, progress: viewProgress, review: viewReview }[tab]();
  if (tab === 'progress') drawCharts();
}

function banner() {
  const box = (text, act, label) => `<div class="banner">${text}${act ? `<button data-act="${act}">${label}</button>` : ''}</div>`;
  if (example) return box("This is example data. Nothing you change here is kept.", 'example-off', 'Start with my own');
  if (window.LAP_PREVIEW) return box("This is a preview, so nothing you enter is kept. Install Lap on your Home Screen to use it for real.", 'example-on', 'Back to example data');
  if (!canSave) return box("This browser isn't letting Lap save, so entries disappear when you close it. Open Lap from your Home Screen instead of a private tab or preview.");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (ios && !installed) return box("Add Lap to your Home Screen before you log anything: tap Share, then Add to Home Screen. What you enter here in the browser may not carry over.");
  const since = state.lastBackup || firstLog();
  if (tab === 'today' && since && daysBetween(since, today()) >= 14) return box(state.lastBackup ? `Your last backup was ${daysBetween(since, today())} days ago.` : "You haven't saved a backup yet. If the app is removed, your data goes with it.", 'export', 'Save a backup');
  return '';
}

const relDay = d => d === today() ? 'Today' : d === addDays(today(), -1) ? 'Yesterday' : dateText(d, { weekday: 'long' });

function viewToday() {
  const isToday = day === today(), mon = monday(day), current = mon === monday(today());
  const pace = (daysBetween(mon, day) + 1) / 7;
  const ms = metrics();
  let steps = [];
  for (const g of state.goals) {
    for (const s of g.steps) if (s.done === day) steps.push({ g, s });
    const next = g.steps.filter(s => !s.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'))[0];
    if (isToday && next) steps.push({ g, s: next });
  }
  steps.sort((a, b) => (!!a.s.done - !!b.s.done) || (a.s.due || '9').localeCompare(b.s.due || '9'));
  return `
  <header class="head">
    <div><h1>${relDay(day)}</h1><p>${dateText(day, { day: 'numeric', month: 'long', ...(relDay(day) === 'Today' || relDay(day) === 'Yesterday' ? { weekday: 'long' } : { year: 'numeric' }) })}</p></div>
    <div class="tools">
      <button class="icon-btn" data-act="day" data-n="-1" aria-label="Previous day">${icon('left')}</button>
      <button class="icon-btn" data-act="day" data-n="1" aria-label="Next day" ${isToday ? 'disabled' : ''}>${icon('right')}</button>
      <button class="icon-btn" data-act="settings" aria-label="Settings">${icon('gear')}</button>
    </div>
  </header>
  <div class="lanes">${ms.map(m => {
    const v = valueOn(day, m.id);
    return `<div class="lane" data-lane="${esc(m.id)}">
      <div class="lane-top"><div><h2>${esc(m.name)}</h2><p class="small" data-sum></p></div>
        <div class="stepper">
          <button data-act="bump" data-id="${esc(m.id)}" data-n="-1" aria-label="Less ${esc(m.name)}">${icon('minus')}</button>
          <input inputmode="decimal" enterkeyhint="done" autocomplete="off" data-metric="${esc(m.id)}" aria-label="${esc(m.name)}${m.unit ? ' in ' + esc(m.unit) : ''}" value="${v === undefined ? '' : plain(v)}" placeholder="0" class="${v === undefined ? 'empty' : ''}">
          <button class="plus" data-act="bump" data-id="${esc(m.id)}" data-n="1" aria-label="More ${esc(m.name)}">${icon('plus')}</button>
        </div></div>
      <div class="track"><i></i>${current ? `<b style="left:${pace * 100}%"></b>` : ''}</div>
    </div>`;
  }).join('')}</div>
  ${ms.length ? (current ? `<p class="key small muted"><i></i>Even pace for your weekly targets</p>` : '') : `<button class="link" data-act="settings">Choose what to track</button>`}
  ${!example && !firstLog() ? `<section><p class="muted">Nothing logged yet. Tap + to log your first number, or see how it looks when it's in use.</p><button class="link" data-act="example-on">Open example data</button></section>` : ''}
  <section><h2>${isToday ? 'Next steps' : 'Steps finished'}</h2>
    ${steps.length ? `<ul class="steps">${steps.map(({ g, s }) => stepRow(g, s, true)).join('')}</ul>`
      : `<p class="muted">${!isToday ? 'None on this day.' : state.goals.length ? 'Your goals have no open steps.' : 'Add a goal and its next step shows up here.'}</p>${isToday ? `<button class="link" data-act="${state.goals.length ? 'tab' : 'goal-new'}" data-id="board">${state.goals.length ? 'Go to your board' : 'Add a goal'}</button>` : ''}`}
  </section>
  <section><label class="f" style="margin:0"><h2>Note</h2><small>Anything worth remembering when you review the week</small>
    <textarea data-note rows="2">${esc(state.days[day]?.note)}</textarea></label></section>`;
}

function paintLanes() {
  const mon = monday(day), current = mon === monday(today());
  for (const el of document.querySelectorAll('[data-lane]')) {
    const m = state.metrics.find(x => x.id === el.dataset.lane), sum = weekSum(mon, m.id);
    $('[data-sum]', el).textContent = `${fmt(sum)} of ${withUnit(m.target, m.unit)} ${current ? 'this week' : 'that week'}`;
    $('.track i', el).style.width = Math.min(100, sum / m.target * 100) + '%';
  }
}

function stepRow(g, s, showGoal) {
  if (!showGoal && editingStep === s.id) return `<li><form data-form="step-edit" data-goal="${esc(g.id)}" data-id="${esc(s.id)}" style="width:100%;padding:4px 0 16px">
    <label class="f">Step<input class="in" name="text" maxlength="300" required value="${esc(s.text)}"></label>
    <label class="f">Due <input class="in" type="date" name="due" value="${s.due}"></label>
    <div class="row-btns" style="margin-top:14px"><button class="btn">Save step</button><button type="button" class="btn quiet" data-act="step-del" data-goal="${esc(g.id)}" data-id="${esc(s.id)}">Delete step</button></div></form></li>`;
  const late = s.due && !s.done && s.due < today();
  const sub = [showGoal ? esc(g.title) : '', s.due && !s.done ? (late ? `Was due ${short(s.due)}` : `Due ${s.due === today() ? 'today' : short(s.due)}`) : '', !showGoal && s.done ? `Finished ${short(s.done)}` : ''];
  return `<li class="${s.done ? 'done' : ''}">
    <button class="tick" role="checkbox" aria-checked="${!!s.done}" aria-label="${esc(s.text)}" data-act="tick" data-goal="${esc(g.id)}" data-id="${esc(s.id)}"><span>${icon('check')}</span></button>
    <button class="step-body" data-act="${showGoal ? 'goal' : 'step-edit'}" data-id="${esc(showGoal ? g.id : s.id)}"><span>${esc(s.text)}</span>${sub[0] ? `<small>${sub[0]}</small>` : ''}${sub[1] ? `<small class="${late ? 'late' : ''}">${sub[1]}</small>` : ''}${sub[2] ? `<small>${sub[2]}</small>` : ''}</button></li>`;
}

function pic(g, cls = '') {
  const { p } = goalProgress(g), src = photos[g.id];
  return `<span class="pic ${cls} ${src ? '' : 'plain'} ${p > .72 ? 'high' : ''}" style="--p:${p * 100}%">
    ${src ? `<img class="base" src="${esc(src)}" alt=""><span class="lit"><img src="${esc(src)}" alt=""></span>` : '<span class="lit"></span>'}
    <span class="level"><b>${p >= 1 ? 'Done' : pct(p) + '%'}</b></span></span>`;
}
function dueText(g, tile) {
  if (!g.due) return '';
  const n = daysBetween(today(), g.due), by = `by ${short(g.due)}`;
  if (goalProgress(g).p >= 1) return tile ? '' : by;
  return (tile ? '' : by + ', ') + (n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} over` : n === 0 ? 'due today' : `${n} ${n === 1 ? 'day' : 'days'} left`);
}

function viewBoard() {
  const gs = state.goals, lone = (gs.length - 1) % 2 === 1;
  return `<header class="head"><div><h1>Board</h1><p>Pictures fill with colour as you get closer.</p></div></header>
  <div class="board">${gs.map((g, i) => `<button class="tile ${i ? '' : 'wide'}" data-act="goal" data-id="${esc(g.id)}">${pic(g)}
      <strong>${esc(g.title)}</strong><small>${esc(goalProgress(g).text)}</small>${dueText(g, true) ? `<small>${dueText(g, true)}</small>` : ''}</button>`).join('')}
    <button class="tile new ${lone ? '' : 'wide'}" data-act="goal-new">${icon('plus')}<span>${gs.length ? 'New goal' : 'Add your first goal'}</span></button>
  </div>`;
}

/* ---------- Charts: one weekly bar chart per number, never two scales on one chart ---------- */
function weekSeries(m) {
  const first = firstLog(), now = monday(today()), out = [];
  for (let i = range - 1; i >= 0; i--) {
    const mon = addDays(now, -7 * i);
    out.push({ mon, now: i === 0, v: first && addDays(mon, 6) >= first ? weekSum(mon, m.id) : null });
  }
  return out;
}
function compare(m) {
  const first = firstLog(), now = monday(today());
  if (!first) return '';
  let start = monday(first); if (start !== first) start = addDays(start, 7);
  const full = []; for (let w = start; w < now; w = addDays(w, 7)) full.push(weekSum(w, m.id));
  const n = Math.min(4, Math.floor(full.length / 2));
  if (!n) return 'A comparison appears after two full weeks of check-ins.';
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  const a = Math.round(avg(full.slice(-n)) * 10) / 10, b = Math.round(avg(full.slice(-2 * n, -n)) * 10) / 10;
  return n === 1 ? `Last full week: ${withUnit(a, m.unit)}. The one before: ${withUnit(b, m.unit)}.`
    : `Weekly average, last ${n} full weeks: ${withUnit(a, m.unit)}. The ${n} before that: ${withUnit(b, m.unit)}.`;
}
function viewProgress() {
  const has = firstLog();
  return `<header class="head"><div><h1>Progress</h1><p>Weekly totals, Monday to Sunday</p></div></header>
  ${!has ? `<p>Your graphs start with your first check-in.</p><button class="link" data-act="tab" data-id="today">Log today</button><br><button class="link" data-act="example-on">Open example data</button>` : `
  <div class="seg" role="group" aria-label="Time range">${[[8, '8 weeks'], [26, '26 weeks']].map(([n, t]) => `<button data-act="range" data-n="${n}" aria-pressed="${range === n}">${t}</button>`).join('')}</div>
  ${metrics().map(m => `<figure class="chart" data-chart="${esc(m.id)}"><div class="chart-top"><h2>${esc(m.name)}</h2><span class="tkey">Target ${withUnit(m.target, esc(m.unit))}</span></div>
    <div class="read" aria-live="polite"><b></b><span></span></div><div class="plot-box"></div>
    <p class="small">${esc(compare(m))}</p>
    <details><summary>Show as table</summary><table><tr><th>Week of</th><th>Total</th><th>Target</th></tr>${weekSeries(m).filter(w => w.v !== null).reverse().map(w => `<tr><td>${short(w.mon)}${w.now ? ', so far' : ''}</td><td>${withUnit(w.v, esc(m.unit))}</td><td>${withUnit(m.target, esc(m.unit))}</td></tr>`).join('')}</table></details>
  </figure>`).join('')}
  <p class="small muted" style="margin-top:20px">Days you didn't log count as zero. The outlined bar is the week still in progress.</p>`}`;
}
function niceMax(v) {
  const e = 10 ** Math.floor(Math.log10(v || 1));
  return [1, 2, 4, 5, 6, 8, 10].map(k => k * e).find(k => k >= v * 1.04) || 20 * e;
}
function drawCharts() {
  for (const fig of document.querySelectorAll('[data-chart]')) drawChart(fig);
}
function drawChart(fig) {
  const m = state.metrics.find(x => x.id === fig.dataset.chart), data = weekSeries(m), box = $('.plot-box', fig);
  const W = Math.max(260, box.clientWidth), H = 150, L = 34, top = 12, bottom = 24;
  const max = niceMax(Math.max(m.target, ...data.map(d => d.v || 0))), y = v => top + H - v / max * H;
  const band = (W - L) / data.length, bw = Math.min(24, Math.max(4, band - Math.max(3, band * .3)));
  let sel = picked[m.id]; if (!(sel >= 0 && sel < data.length) || data[sel].v === null) sel = data.length - 1;
  const bar = (d, i) => {
    if (!d.v) return '';
    const inset = d.now ? .75 : 0, x = L + band * i + (band - bw) / 2 + inset, w = bw - inset * 2, h = Math.max(2, top + H - y(d.v)), r = Math.min(4, h, w / 2), t = top + H - h;
    return `<path class="bar ${d.now ? 'now' : ''}" d="M${x} ${top + H}V${t + r}Q${x} ${t} ${x + r} ${t}H${x + w - r}Q${x + w} ${t} ${x + w} ${t + r}V${top + H}Z"/>`;
  };
  const every = data.length > 8 ? 6 : 2;
  const labels = data.map((d, i) => (data.length - 1 - i) % every === 0 ? `<text x="${L + band * (i + .5)}" y="${top + H + 20}" text-anchor="${i === data.length - 1 ? 'end' : 'middle'}" ${i === data.length - 1 ? `dx="${Math.min(band / 2, 18)}"` : ''}>${dateText(d.mon, { day: 'numeric', month: 'short' })}</text>` : '').join('');
  box.innerHTML = `<svg class="plot" viewBox="0 0 ${W} ${top + H + bottom}" tabindex="0" role="img" aria-label="${esc(m.name)}, weekly totals. Use the left and right arrow keys to read each week.">
    ${[0, max / 2, max].map(t => `<line class="grid" x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4.5}" text-anchor="end">${fmt(t)}</text>`).join('')}
    ${data.map(bar).join('')}
    <line class="goal" x1="${L}" x2="${W}" y1="${y(m.target)}" y2="${y(m.target)}"/>
    <rect class="sel" x="${L + band * sel + (band - bw) / 2}" width="${bw}" y="${top + H + 2}" height="3" rx="1.5"/>
    ${labels}</svg>`;
  const s = data[sel];
  $('.read b', fig).textContent = withUnit(s.v || 0, m.unit);
  $('.read span', fig).textContent = `Week of ${short(s.mon)}${s.now ? ', so far' : ''}`;
  const pick = i => { i = Math.max(0, Math.min(data.length - 1, i)); if (data[i].v === null || i === sel) return false; picked[m.id] = i; drawChart(fig); return true; };
  const svg = $('svg', box), at = e => { const r = svg.getBoundingClientRect(); return Math.floor(((e.clientX - r.left) * W / r.width - L) / band); };
  svg.onpointerdown = e => pick(at(e));
  svg.onpointermove = e => pick(at(e));
  svg.onkeydown = e => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (k) { e.preventDefault(); if (pick(sel + k)) $('svg', box).focus(); } };
}

/* ---------- Weekly review ---------- */
const weekName = w => w === monday(today()) ? 'This week' : w === addDays(monday(today()), -7) ? 'Last week' : `Week of ${short(w)}`;
const hasReview = r => r && (r.worked || r.blocked || r.change);
function viewReview() {
  const end = addDays(week, 6), prev = addDays(week, -7), r = state.reviews[week] || {}, before = state.reviews[prev];
  const now = week === monday(today()), first = firstLog();
  const steps = state.goals.flatMap(g => g.steps.filter(s => s.done >= week && s.done <= end).map(s => ({ g, s })));
  const notes = []; for (let i = 0; i < 7; i++) { const d = addDays(week, i); if (state.days[d]?.note) notes.push([d, state.days[d].note]); }
  const past = Object.keys(state.reviews).filter(w => w !== week && hasReview(state.reviews[w])).sort().reverse();
  const elapsed = now ? daysBetween(week, today()) + 1 : 7;
  const field = (k, title, hint) => `<label class="f">${title}${hint ? `<small>${hint}</small>` : ''}<textarea data-review="${k}" rows="3">${esc(r[k])}</textarea></label>`;
  return `<header class="head"><div><h1>${weekName(week)}</h1><p>${short(week)} to ${short(end)}</p></div>
    <div class="tools"><button class="icon-btn" data-act="week" data-n="-1" aria-label="Previous week">${icon('left')}</button><button class="icon-btn" data-act="week" data-n="1" aria-label="Next week" ${now ? 'disabled' : ''}>${icon('right')}</button></div></header>
  ${before?.change ? `<div class="promise"><p class="small muted">The week before, you decided to change this</p><p>${esc(before.change)}</p></div>` : ''}
  <table><tr><th>Logged ${loggedDays(week)} of ${elapsed} ${elapsed === 1 ? 'day' : 'days'}</th><th>Total</th><th>Target</th><th>Week before</th></tr>
  ${metrics().map(m => `<tr><td>${esc(m.name)}</td><td><b>${withUnit(weekSum(week, m.id), esc(m.unit))}</b></td><td>${withUnit(m.target, esc(m.unit))}</td><td>${first && addDays(prev, 6) >= first ? withUnit(weekSum(prev, m.id), esc(m.unit)) : 'no data'}</td></tr>`).join('')}</table>
  ${steps.length ? `<section><h2>Steps finished</h2><ul class="notes">${steps.map(({ g, s }) => `<li>${esc(s.text)}<br><span class="small muted">${esc(g.title)}</span></li>`).join('')}</ul></section>` : ''}
  ${notes.length ? `<section><h2>Your notes</h2><ul class="notes">${notes.map(([d, n]) => `<li><span class="small muted">${dateText(d, { weekday: 'long' })}</span><br>${esc(n)}</li>`).join('')}</ul></section>` : ''}
  <section><h2>Look back</h2>
    ${field('worked', 'What worked?')}${field('blocked', 'What got in the way?')}${field('change', 'One thing to change next week', 'You will see this at the top of next week’s review')}</section>
  ${past.length ? `<section class="past"><h2>Earlier reviews</h2>${past.map(w => `<button data-act="week-go" data-id="${w}"><b>${weekName(w)}</b>${['worked', 'blocked', 'change'].map((k, i) => state.reviews[w][k] ? `<span>${['Worked', 'In the way', 'Change'][i]}: ${esc(state.reviews[w][k])}</span>` : '').join('')}</button>`).join('')}</section>` : ''}`;
}

/* ---------- Sheets ---------- */
function openSheet(v) {
  sheetView = v; editingStep = null; formPhoto = undefined;
  drawSheet();
  if (!sheet.open) { sheet.showModal(); document.documentElement.style.overflow = 'hidden'; }
  sheet.scrollTop = 0;
}
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('close', () => { document.documentElement.style.overflow = ''; document.body.append(toastEl); sheetView = null; render(); paintLanes(); });

function drawSheet() {
  sheetIn.innerHTML = { goal: sheetGoal, form: sheetForm, settings: sheetSettings }[sheetView.type]();
}
const bar = (left, leftAct, right = '') => `<div class="sheet-bar"><button type="button" class="link" data-act="${leftAct}">${left}</button>${right}</div>`;

function sheetGoal() {
  const g = state.goals.find(x => x.id === sheetView.id), prog = goalProgress(g);
  const open = g.steps.filter(s => !s.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9')), done = g.steps.filter(s => s.done).sort((a, b) => b.done.localeCompare(a.done));
  return `${bar('Close', 'close', `<button class="link" data-act="goal-form" data-id="${esc(g.id)}">Edit</button>`)}
  <div class="sheet-body">${pic(g, 'big')}
    <h1 id="sheet-title">${esc(g.title)}</h1>
    ${g.why ? `<p style="margin-top:6px">${esc(g.why)}</p>` : ''}
    <p class="muted" style="margin-top:6px">${esc(prog.text)}${g.mode.startsWith('m:') ? ` logged since ${short(g.created)}` : ''}${g.due ? `<br>${dueText(g)}` : ''}</p>
    ${g.mode === 'number' ? `<form data-form="number" data-goal="${esc(g.id)}"><label class="f">Where are you now?<div style="display:flex;gap:10px;align-items:stretch"><input class="in" inputmode="decimal" name="current" value="${plain(g.current)}" autocomplete="off" enterkeyhint="done"><button class="btn" style="margin-top:7px">Update</button></div></label></form>` : ''}
    <section><h2>Plan</h2><ul class="steps">${[...open, ...done].map(s => stepRow(g, s)).join('')}</ul>
      <form class="addstep" data-form="step-add" data-goal="${esc(g.id)}">
        <label class="f" style="margin-top:0">Add a step<input class="in" name="text" maxlength="300" autocomplete="off" enterkeyhint="done" placeholder="Something you can finish in one go"></label>
        <label class="f">Due <small>Optional</small><input class="in" type="date" name="due"></label>
        <button class="btn quiet wide" style="margin-top:14px">Add step</button></form></section>
    <section class="row-btns" style="gap:24px">${state.goals[0] !== g ? `<button class="link" data-act="goal-top" data-id="${esc(g.id)}">Move to top of board</button>` : ''}<button class="link danger" data-act="goal-del" data-id="${esc(g.id)}">Delete goal</button></section>
  </div>`;
}

function sheetForm() {
  const g = state.goals.find(x => x.id === sheetView.id) || { title: '', why: '', due: '', mode: 'steps', target: '', unit: '' };
  const src = formPhoto === undefined ? photos[g.id] : formPhoto;
  const opts = [['steps', 'Steps I tick off'], ['number', 'A number I update'], ...state.metrics.filter(m => !m.archived || g.mode === 'm:' + m.id).map(m => ['m:' + m.id, `Total ${m.name.toLowerCase()} from my check-ins`])];
  return `<form data-form="goal" data-id="${esc(g.id || '')}" novalidate>
  ${bar('Cancel', g.id ? 'goal-back' : 'close', '<button class="link">Save</button>')}
  <div class="sheet-body"><h1 id="sheet-title" style="margin-top:0">${g.id ? 'Edit goal' : 'New goal'}</h1>
    <div data-photo-box style="margin-top:18px">${photoBox(src)}</div>
    <label class="f">Goal<input class="in" name="title" maxlength="200" autocomplete="off" value="${esc(g.title)}" placeholder="Run a half marathon"></label><p class="err" data-err="title" hidden>Give the goal a name.</p>
    <label class="f">Why it matters <small>Optional</small><textarea name="why" rows="2" maxlength="1000">${esc(g.why)}</textarea></label>
    <label class="f">Finish by <small>Optional</small><input class="in" type="date" name="due" value="${esc(g.due)}"></label>
    <label class="f">Measure progress by<select class="in" name="mode">${opts.map(([v, t]) => `<option value="${esc(v)}" ${g.mode === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <div class="pair" data-target ${g.mode === 'steps' ? 'hidden' : ''} style="${g.mode === 'steps' ? 'display:none' : ''}"><label class="f">Target<input class="in" inputmode="decimal" name="target" autocomplete="off" value="${g.target ? plain(g.target) : ''}" placeholder="500"></label>
      <label class="f" data-unit style="${g.mode === 'number' ? '' : 'display:none'}">Unit<input class="in" name="unit" maxlength="10" autocomplete="off" value="${esc(g.unit)}" placeholder="km"></label></div><p class="err" data-err="target" hidden>Enter a target above zero.</p>
    <button class="btn wide" style="margin-top:26px">${g.id ? 'Save goal' : 'Add goal'}</button>
  </div></form>`;
}
const photoBox = src => `${src ? `<span class="pic big"><img src="${esc(src)}" alt="Goal picture"></span>` : ''}
  <div class="row-btns" style="gap:22px"><label class="link" style="display:inline-flex;align-items:center;cursor:pointer">${src ? 'Change picture' : 'Add a picture'}<input type="file" accept="image/*" data-photo style="position:absolute;width:1px;height:1px;opacity:0"></label>${src ? '<button type="button" class="link danger" data-act="photo-del">Remove picture</button>' : ''}</div>`;

function sheetSettings() {
  const ms = metrics();
  return `${bar('Done', 'close')}<div class="sheet-body"><h1 id="sheet-title" style="margin-top:0">Settings</h1>
  <section style="margin-top:22px"><h2>What you track</h2><p class="muted">Two or three numbers is plenty. Changes save as you type.</p>
  ${ms.map(m => `<div class="metric-form" data-mid="${esc(m.id)}">
    <label class="f">Name<input class="in" data-mf="name" maxlength="40" autocomplete="off" value="${esc(m.name)}"></label>
    <div class="pair"><label class="f">Weekly target<input class="in" data-mf="target" inputmode="decimal" autocomplete="off" value="${plain(m.target)}"></label><label class="f">Unit<input class="in" data-mf="unit" maxlength="10" autocomplete="off" value="${esc(m.unit)}" placeholder="none"></label></div>
    <div class="pair" style="align-items:end"><label class="f">Each tap adds<input class="in" data-mf="step" inputmode="decimal" autocomplete="off" value="${plain(m.step)}"></label><button class="link danger" style="min-height:50px" data-act="metric-del" data-id="${esc(m.id)}">Stop tracking</button></div></div>`).join('')}
  ${ms.length < 4 ? `<button class="btn quiet wide" style="margin-top:18px" data-act="metric-add">Track another number</button>` : ''}</section>
  <section><h2>Backup</h2><p class="muted">Everything is stored on this phone only. Removing the app from your Home Screen deletes it, so keep a copy in Files.</p>
    <p class="muted" style="margin:8px 0 14px">Last backup: ${state.lastBackup ? short(state.lastBackup) : 'never'}</p>
    <div class="row-btns"><button class="btn" data-act="export" ${example ? 'disabled' : ''}>Save a backup</button><label class="btn quiet" style="display:inline-flex;align-items:center;cursor:pointer">Restore a backup<input type="file" accept=".json,application/json" data-import style="position:absolute;width:1px;height:1px;opacity:0"></label></div></section>
  ${example ? '' : '<section><h2>Example</h2><p class="muted">See the app with five months of made-up data. Your own data stays as it is.</p><button class="link" data-act="example-on">Open example data</button></section>'}</div>`;
}

/* ---------- Toast ---------- */
const toastEl = $('#toast'); let toastTimer, undoFn;
function toast(text, undo) {
  (sheet.open ? sheet : document.body).append(toastEl);
  undoFn = undo; toastEl.innerHTML = `<span>${esc(text)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`;
  requestAnimationFrame(() => toastEl.classList.add('on'));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on'), undo ? 7000 : 3500);
}
const dropUndo = () => { undoFn = null; toastEl.classList.remove('on'); };   // an old Undo must never cross between example and own data
function snapshot() {
  const s = JSON.stringify(state), p = { ...photos };
  return () => { state = JSON.parse(s); photos = p; save(true); closeSheet(); render(); paintLanes(); };
}

/* ---------- Actions ---------- */
const goalOf = id => state.goals.find(g => g.id === id);
const dayRec = d => state.days[d] ||= { m: {}, note: '' };
const tidy = d => { const r = state.days[d]; if (r && !r.note && !Object.keys(r.m).length) delete state.days[d]; };
const refresh = () => { render(); paintLanes(); };

function setMetric(id, v) {
  const r = dayRec(day);
  if (v === null) delete r.m[id]; else r.m[id] = v;
  tidy(day); save(); paintLanes();
}

const act = {
  tab(b) { tab = b.dataset.id; if (tab === 'today') day = today(); if (tab === 'review') week = monday(today()); refresh(); scrollTo(0, 0); },
  day(b) { const d = addDays(day, +b.dataset.n); if (d <= today()) { day = d; refresh(); $(`[data-act=day][data-n="${b.dataset.n}"]`)?.focus(); } },
  week(b) { const w = addDays(week, 7 * b.dataset.n); if (w <= monday(today())) { week = w; refresh(); $(`[data-act=week][data-n="${b.dataset.n}"]`)?.focus(); } },
  'week-go'(b) { week = b.dataset.id; refresh(); scrollTo(0, 0); },
  range(b) { range = +b.dataset.n; picked = {}; refresh(); $(`[data-act=range][data-n="${range}"]`)?.focus(); },
  bump(b) {
    const id = b.dataset.id, m = state.metrics.find(x => x.id === id), v = Math.max(0, round((valueOn(day, id) || 0) + m.step * b.dataset.n));
    setMetric(id, v);
    const input = $(`[data-metric="${CSS.escape(id)}"]`); input.value = plain(v); input.classList.remove('empty');
  },
  tick(b) {
    const g = goalOf(b.dataset.goal), s = g.steps.find(x => x.id === b.dataset.id), from = goalProgress(g).p;
    s.done = s.done ? null : (sheet.open ? today() : day); save();
    if (sheet.open) { const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; raise(from, goalProgress(g).p); } else refresh();
    if (from < 1 && goalProgress(g).p >= 1) toast(`${g.title}: done.`);
    $(`[data-act=tick][data-id="${CSS.escape(s.id)}"]`)?.focus({ preventScroll: true });
  },
  goal(b) { openSheet({ type: 'goal', id: b.dataset.id }); },
  'goal-new'() { openSheet({ type: 'form', id: null }); },
  'goal-form'(b) { openSheet({ type: 'form', id: b.dataset.id }); },
  'goal-back'() { openSheet({ type: 'goal', id: sheetView.id }); },
  'goal-top'(b) { const g = goalOf(b.dataset.id); state.goals = [g, ...state.goals.filter(x => x !== g)]; save(); closeSheet(); scrollTo(0, 0); toast('Moved to the top.'); },
  'goal-del'(b) { const undo = snapshot(), id = b.dataset.id; state.goals = state.goals.filter(g => g.id !== id); delete photos[id]; save(true); closeSheet(); toast('Goal deleted.', undo); },
  'step-edit'(b) { editingStep = b.dataset.id; const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; },
  'step-del'(b) { const undo = snapshot(), g = goalOf(b.dataset.goal); g.steps = g.steps.filter(s => s.id !== b.dataset.id); editingStep = null; save(); drawSheet(); toast('Step deleted.', undo); },
  'photo-del'() { formPhoto = null; $('[data-photo-box]').innerHTML = photoBox(null); },
  settings() { openSheet({ type: 'settings' }); },
  'metric-add'() { state.metrics.push({ id: uid(), name: 'New number', unit: '', step: 1, target: 5 }); save(); drawSheet(); const f = [...document.querySelectorAll('[data-mf=name]')].pop(); f.focus(); f.select(); },
  'metric-del'(b) { const undo = snapshot(), m = state.metrics.find(x => x.id === b.dataset.id); m.archived = true; save(); drawSheet(); toast(`Stopped tracking ${m.name}.`, undo); },
  close: closeSheet,
  export: exportData,
  undo() { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); f?.(); },
  'example-on'() { dropUndo(); if (!example) { real = { state, photos }; example = true; ({ state, photos } = makeExample()); } day = today(); week = monday(today()); picked = {}; closeSheet(); refresh(); scrollTo(0, 0); },
  'example-off'() { dropUndo(); example = false; state = real.state; photos = real.photos; real = null; tab = 'today'; day = today(); picked = {}; refresh(); scrollTo(0, 0); }
};
/* Let the picture fill from the old level to the new one */
function raise(from, to) {
  const el = $('.pic.big', sheetIn); if (!el || from === to) return;
  el.style.setProperty('--p', from * 100 + '%'); el.getBoundingClientRect();
  requestAnimationFrame(() => el.style.setProperty('--p', to * 100 + '%'));
}

document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) act[b.dataset.act]?.(b); });

document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if ('metric' in d) { const v = t.value.trim() === '' ? null : toNum(t.value); if (v !== null || t.value.trim() === '') setMetric(d.metric, v); t.classList.toggle('empty', t.value.trim() === ''); }
  else if ('note' in d) { dayRec(day).note = t.value; tidy(day); save(); }
  else if ('review' in d) { (state.reviews[week] ||= { worked: '', blocked: '', change: '' })[d.review] = t.value; if (!hasReview(state.reviews[week])) delete state.reviews[week]; save(); }
  else if ('mf' in d) {
    const m = state.metrics.find(x => x.id === t.closest('[data-mid]').dataset.mid);
    if (d.mf === 'name') { if (t.value.trim()) m.name = t.value.trim(); }
    else if (d.mf === 'unit') m.unit = t.value.trim();
    else { const n = toNum(t.value); if (n) m[d.mf] = n; }
    save();
  } else if (t.name === 'mode') {
    $('[data-target]').style.display = t.value === 'steps' ? 'none' : ''; $('[data-target]').hidden = t.value === 'steps';
    $('[data-unit]').style.display = t.value === 'number' ? '' : 'none';
  }
});
document.addEventListener('change', async e => {
  const t = e.target, d = t.dataset;
  if ('metric' in d) { const v = valueOn(day, d.metric); t.value = v === undefined ? '' : plain(v); }
  else if ('mf' in d) { const m = state.metrics.find(x => x.id === t.closest('[data-mid]').dataset.mid); t.value = typeof m[d.mf] === 'number' ? plain(m[d.mf]) : m[d.mf]; }
  else if ('photo' in d && t.files[0]) { try { formPhoto = await shrink(t.files[0]); $('[data-photo-box]').innerHTML = photoBox(formPhoto); } catch { toast("That file couldn't be read as a picture. Try a JPEG or PNG."); } }
  else if ('import' in d && t.files[0]) importData(t.files[0]);
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && 'metric' in (e.target.dataset || {})) e.target.blur(); });
document.addEventListener('focusin', e => { if ('metric' in (e.target.dataset || {})) setTimeout(() => e.target.select?.(), 0); });

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, d = f.dataset, val = n => (f.elements[n]?.value || '').trim();
  if (d.form === 'step-add') {
    if (!val('text')) return f.elements.text.focus();
    const g = goalOf(d.goal), from = goalProgress(g).p;
    g.steps.push({ id: uid(), text: val('text'), due: val('due'), done: null }); save();
    const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; raise(from, goalProgress(g).p); $('[name=text]', sheetIn).focus();
  } else if (d.form === 'step-edit') {
    if (!val('text')) return f.elements.text.focus();
    Object.assign(goalOf(d.goal).steps.find(s => s.id === d.id), { text: val('text'), due: val('due') });
    editingStep = null; save(); const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y;
  } else if (d.form === 'number') {
    const g = goalOf(d.goal), v = toNum(val('current')), from = goalProgress(g).p;
    if (v === null) return toast('Enter a number.');
    g.current = v; save(); document.activeElement.blur(); drawSheet(); sheet.scrollTop = 0; raise(from, goalProgress(g).p);
    if (from < 1 && goalProgress(g).p >= 1) toast(`${g.title}: done.`);
  } else if (d.form === 'goal') {
    const mode = val('mode'), target = toNum(val('target')) || 0, bad = { title: !val('title'), target: mode !== 'steps' && !target };
    for (const k in bad) $(`[data-err=${k}]`, f).hidden = !bad[k];
    if (bad.title || bad.target) return f.elements[bad.title ? 'title' : 'target'].focus();
    let g = goalOf(d.id);
    if (!g) { g = { id: uid(), created: today(), current: 0, steps: [] }; state.goals.push(g); }
    Object.assign(g, { title: val('title'), why: val('why'), due: val('due'), mode, target, unit: val('unit') });
    if (formPhoto !== undefined) { if (formPhoto) photos[g.id] = formPhoto; else delete photos[g.id]; }
    save(formPhoto !== undefined); openSheet({ type: 'goal', id: g.id });
  }
});

/* Pictures are scaled down so storage and backups stay small */
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1100 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .82);
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Backup ---------- */
async function exportData() {
  if (example) return;
  const name = `lap-backup-${today()}.json`, before = state.lastBackup;
  state.lastBackup = today();
  const file = new File([JSON.stringify({ app: 'lap', state, photos })], name, { type: 'application/json' });
  let sent = false;
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); sent = true; }
    catch (err) { if (err.name === 'AbortError') { state.lastBackup = before; return; } }
  }
  if (!sent) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  save(); if (sheet.open) drawSheet(); else refresh(); toast('Backup saved.');
}
async function importData(file) {
  try {
    const raw = JSON.parse(await file.text()), next = clean(raw.state);
    if (example) { example = false; state = real.state; photos = real.photos; real = null; }
    const undo = snapshot(); state = next; photos = cleanPhotos(raw.photos); picked = {};
    await save(true); closeSheet(); refresh(); toast('Backup restored.', undo);
  } catch { toast("That isn't a Lap backup. Pick the .json file you saved from this app."); }
}

/* ---------- Example data (never stored) ---------- */
function makeExample() {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const s = fresh(), t = today(), ago = n => addDays(t, -n), notes = { 1: 'Phone in another room before lunch. Best block of the week.', 3: 'Slept badly, skipped the gym.', 8: 'Two meetings ate the morning.', 10: 'Long run felt easy.' };
  for (let i = 146; i >= 0; i--) {
    const d = ago(i), wd = (toDate(d).getDay() + 6) % 7, grow = 1 - i / 146, dip = i > 52 && i < 67 ? .35 : 1, wknd = wd > 4;
    if (i && rnd() < .1) continue;
    s.days[d] = { m: { focus: Math.round((wknd ? .8 : 1.7 + grow * 1.3) * dip * (.6 + rnd() * .8) * 2) / 2, tasks: Math.round((wknd ? 1 : 3 + grow * 1.2) * dip * (.5 + rnd())), workouts: rnd() < (.42 + grow * .2) * dip ? 1 : 0 }, note: notes[i] || '' };
  }
  const step = (text, done, due = '') => ({ id: uid(), text, due, done });
  s.goals = [
    { id: 'e1', title: 'Run a half marathon', why: 'Finish one before my next birthday.', due: addDays(t, 117), mode: 'steps', current: 0, target: 0, unit: '', created: ago(120), steps: [step('Run 5 km without stopping', ago(96)), step('Run 10 km', ago(58)), step('Buy proper shoes', ago(44)), step('Run 15 km', ago(2)), step('Register for the race', null, addDays(t, 5)), step('Run 18 km', null, addDays(t, 30))] },
    { id: 'e2', title: 'Read 12 books', why: '', due: addDays(t, 60), mode: 'number', current: 9, target: 12, unit: 'books', created: ago(140), steps: [] },
    { id: 'e3', title: 'Launch my portfolio site', why: 'Something to show when I apply for work.', due: addDays(t, 24), mode: 'steps', current: 0, target: 0, unit: '', created: ago(40), steps: [step('Pick three projects', ago(20)), step('Write the project texts', null, ago(1)), step('Build the pages', null), step('Ask two people to test it', null)] },
    { id: 'e4', title: '300 focused hours', why: '', due: '', mode: 'm:focus', current: 0, target: 300, unit: '', created: ago(146), steps: [] }
  ];
  const mon = monday(t);
  s.reviews[addDays(mon, -7)] = { worked: 'Planning the next day the evening before.', blocked: 'Checking messages first thing.', change: 'No phone until the first focus block is done.' };
  s.reviews[addDays(mon, -14)] = { worked: 'Training in the morning.', blocked: 'Too many small tasks.', change: 'Plan at most five tasks a day.' };
  const svg = b => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 440" preserveAspectRatio="xMidYMid slice">${b}</svg>`);
  const books = [['#C8452F', 62, 300], ['#E9B44C', 44, 262], ['#1F6F78', 70, 322], ['#F2E3C6', 38, 280], ['#3D405B', 56, 306], ['#D9764A', 48, 250], ['#5E8C61', 66, 312], ['#8C3B4A', 42, 286], ['#E9B44C', 58, 300], ['#1F6F78', 46, 268], ['#C8452F', 60, 318]];
  let x = 14;
  return { state: s, photos: {
    e1: svg('<rect width="640" height="440" fill="#F7B267"/><circle cx="455" cy="165" r="62" fill="#FFF1C9"/><path d="M0 230L110 130 210 215 330 95 470 225 560 160 640 220V440H0Z" fill="#7A6C9D"/><path d="M0 290Q160 200 330 270T640 240V440H0Z" fill="#3E7C6B"/><path d="M0 350Q200 270 400 330T640 310V440H0Z" fill="#24594A"/><path d="M250 440Q330 380 300 345T372 292Q388 280 372 270L382 270Q404 282 390 297 350 330 360 350 400 385 400 440Z" fill="#F3DFC1"/>'),
    e2: svg(`<rect width="640" height="440" fill="#F0D9B5"/>${books.map(([c, w, h]) => { const r = `<rect x="${x}" y="${392 - h}" width="${w}" height="${h}" fill="${c}"/><rect x="${x}" y="${392 - h + 34}" width="${w}" height="10" fill="#fff" opacity=".45"/>`; x += w + 2; return r; }).join('')}<rect y="392" width="640" height="48" fill="#7B4B2A"/>`)
  } };
}

/* ---------- Start ---------- */
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => tab === 'progress' && drawCharts(), 120); });
/* iOS keeps the app suspended for days: move on to the new day when it comes back */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || today() === knownToday) return;
  const was = knownToday; knownToday = today();
  if (day === was) day = today(); if (week === monday(was)) week = monday(today());
  if (!sheet.open) refresh();
});

(async () => {
  canSave = !window.LAP_PREVIEW && await store.open();
  if (canSave) {
    try {
      const s = await store.get('state'), p = await store.get('photos');
      if (s) state = clean(JSON.parse(s));
      if (p) photos = cleanPhotos(JSON.parse(p));
      navigator.storage?.persist?.().catch(() => {});
    } catch { canSave = false; }          // never overwrite data that couldn't be read
  }
  if (window.LAP_PREVIEW) act['example-on'](); else refresh();
  if (!window.LAP_PREVIEW && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
