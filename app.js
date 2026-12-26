'use strict';

/* ---------- Small helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const round = n => Math.round(n * 100) / 100;
const fmt = n => round(n).toLocaleString('en-GB', { maximumFractionDigits: 2 }).replace(/,/g, '\u00a0');
const plain = n => String(round(n));      // for input fields
/* Reads 1,5 and 1.5 as one and a half, and 1 500, 1,500 and 1.500 as fifteen hundred */
const toNum = s => {
  s = String(s).replace(/[\s']/g, '');
  const cut = /^[1-9]\d{0,2}([.,]\d{3})+$/.test(s) ? -1 : Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  const n = parseFloat(cut < 0 ? s.replace(/[.,]/g, '') : s.slice(0, cut).replace(/[.,]/g, '') + '.' + s.slice(cut + 1));
  return Number.isFinite(n) && n >= 0 ? round(n) : null;
};
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + pad(m) : m) + ':' + pad(s % 60); };     // 1500 s is 25:00
const withUnit = (n, unit) => fmt(n) + (unit ? ' ' + unit : '');

/* Dates are local 'YYYY-MM-DD' strings, so time zones and DST can't shift a day. */
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return iso(d); };
const today = () => iso(new Date());
const monday = s => addDays(s, -((toDate(s).getDay() + 6) % 7));
const WEEK = [0, 1, 2, 3, 4, 5, 6], DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const weekday = s => (toDate(s).getDay() + 6) % 7;      // Monday is 0
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const dateText = (s, opt) => toDate(s).toLocaleDateString('en-GB', opt);
const short = s => dateText(s, s.slice(0, 4) === today().slice(0, 4) ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
const isDay = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s);

const ICON = {
  left: '<path d="M14.5 5l-7 7 7 7"/>', right: '<path d="M9.5 5l7 7-7 7"/>',
  plus: '<path d="M12 4v16M4 12h16"/>', minus: '<path d="M4 12h16"/>', check: '<path d="M4.5 12.5l5 5L19.5 7"/>'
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
    { id: 'workouts', name: 'Workouts', unit: '', step: 1, target: 4 }
  ],
  tasks: [], days: {}, goals: [], reviews: {}, lastBackup: null
});

let state = fresh(), photos = {}, real = null;       // `real` holds your own data while the example is open
let canSave = false, example = false;
let tab = 'today', day = today(), week = monday(today()), range = 8;
let picked = {}, sheetView = null, formPhoto, editingStep = null, editingTask = null, knownToday = today();

async function save(withPhotos) {
  if (example || !canSave) return false;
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
    return true;
  } catch {
    toast("Couldn't save. Free up space on your phone, then try again.");
    return false;
  }
}

/* Backups may be edited by hand or come from an older version, so everything is checked on the way in. */
function clean(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.metrics) || !raw.days || typeof raw.days !== 'object') throw new Error('format');
  const str = (v, max = 4000) => typeof v === 'string' ? v.slice(0, max) : '';
  const num = (v, d) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
  const out = { v: 1, metrics: [], tasks: [], days: {}, goals: [], reviews: {}, lastBackup: isDay(raw.lastBackup) ? raw.lastBackup : null };
  for (const m of raw.metrics) if (m && m.id) out.metrics.push({ id: str(m.id, 40), name: str(m.name, 40) || 'Unnamed', unit: str(m.unit, 10), step: num(m.step, 1) || 1, target: num(m.target, 1) || 1, ...(m.archived ? { archived: true } : {}) });
  for (const t of Array.isArray(raw.tasks) ? raw.tasks : []) if (t && str(t.id) && str(t.text).trim()) out.tasks.push({ id: str(t.id, 40), text: str(t.text, 200), created: isDay(t.created) ? t.created : today(), ...(isDay(t.ended) ? { ended: t.ended } : {}), ...(str(t.plan).trim() ? { plan: str(t.plan, 120).trim() } : {}), ...cleanSched(t.sched) });
  for (const [k, d] of Object.entries(raw.days)) if (isDay(k) && d) {
    const m = {};
    for (const [id, v] of Object.entries(d.m || {})) if (out.metrics.some(x => x.id === id) && num(v, null) !== null) m[id] = v;
    out.days[k] = { m, note: str(d.note), t: (Array.isArray(d.t) ? d.t : []).filter(id => out.tasks.some(t => t.id === id)) };
  }
  for (const g of Array.isArray(raw.goals) ? raw.goals : []) if (g && g.id) out.goals.push({
    id: str(g.id, 40), title: str(g.title, 200) || 'Untitled', why: str(g.why), due: isDay(g.due) ? g.due : '',
    mode: ['steps', 'number', 'time'].includes(g.mode) || out.metrics.some(m => 'm:' + m.id === g.mode) ? g.mode : 'steps',
    current: num(g.current, 0), target: num(g.target, 0), unit: str(g.unit, 10), created: isDay(g.created) ? g.created : today(),
    steps: (Array.isArray(g.steps) ? g.steps : []).filter(s => s && s.id).map(s => ({ id: str(s.id, 40), text: str(s.text, 300), due: isDay(s.due) ? s.due : '', done: isDay(s.done) ? s.done : null })),
    ...(num(g.timeTarget, 0) ? { timeTarget: g.timeTarget } : {}),
    ...(Array.isArray(g.times) ? { times: g.times.filter(t => t && str(t.id) && isDay(t.d) && num(t.s, 0)).map(t => ({ id: str(t.id, 40), d: t.d, s: t.s })) } : {})
  });
  for (const [k, r] of Object.entries(raw.reviews || {})) if (isDay(k) && r) out.reviews[k] = { worked: str(r.worked), blocked: str(r.blocked), change: str(r.change) };
  return out;
}
function cleanSched(list) {
  const ok = (Array.isArray(list) ? list : []).filter(x => x && isDay(x.from) && Array.isArray(x.days)).map(x => ({ from: x.from, days: WEEK.filter(n => x.days.includes(n)) })).filter(x => x.days.length);
  return ok.length ? { sched: ok.sort((a, b) => a.from.localeCompare(b.from)) } : {};
}
const cleanPhotos = p => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => typeof v === 'string' && /^data:image\//.test(v)));

/* ---------- Sums ---------- */
const metrics = () => state.metrics.filter(m => !m.archived);
const valueOn = (d, id) => state.days[d]?.m[id];
const weekSum = (mon, id) => { let t = 0; for (let i = 0; i < 7; i++) t += valueOn(addDays(mon, i), id) || 0; return round(t); };
const loggedDays = mon => { let n = 0; for (let i = 0; i < 7; i++) { const r = state.days[addDays(mon, i)]; if (r && (Object.keys(r.m).length || r.t?.length)) n++; } return n; };
const firstLog = () => Object.keys(state.days).filter(d => Object.keys(state.days[d].m).length).sort()[0] || null;

const firstUse = () => [...Object.keys(state.days), ...state.tasks.map(t => t.created)].sort()[0] || null;

/* Daily tasks are one list that comes back. A day only remembers which ones were crossed out, and a removed task keeps
   its place in the days before it was removed. `sched` holds the weekdays of a task and the date each choice started,
   so changing the days never rewrites earlier weeks. Without `sched` a task is for every day. */
const activeTasks = () => state.tasks.filter(t => !t.ended);
const daysOf = (t, d) => (t.sched || []).filter(x => x.from <= d).pop()?.days || WEEK;
const tasksOn = d => state.tasks.filter(t => (d === today() ? !t.ended : t.created <= d && (!t.ended || d < t.ended)) && (daysOf(t, d).includes(weekday(d)) || isDone(d, t.id)));
const daysText = days => days.length === 7 ? 'Every day' : days.join() === '0,1,2,3,4' ? 'Monday to Friday' : days.join() === '5,6' ? 'Weekends' : days.map(n => DAY_NAMES[n]).join(', ');
const isDone = (d, id) => !!state.days[d]?.t?.includes(id);
function taskCount(d) {
  const all = tasksOn(d), n = all.filter(t => isDone(d, t.id)).length;
  return !all.length ? '' : n === all.length ? (n === 1 ? 'Your daily task is done' : `All ${n} daily tasks done`) : `${n} of ${all.length} daily tasks done`;
}

const bestTime = g => Math.min(...g.times.map(t => t.s));
function goalProgress(g) {
  if (g.mode === 'steps') {
    const done = g.steps.filter(s => s.done).length, all = g.steps.length;
    return { p: all ? done / all : 0, text: all ? `${done} of ${all} steps` : 'No steps yet' };
  }
  if (g.mode === 'time') {                    // the first time is 0 %, the time to beat is 100 %, and the best time counts
    const times = g.times || [], goal = g.timeTarget || 0;
    if (!times.length) return { p: 0, text: `No time yet, goal ${clock(goal)}` };
    const best = bestTime(g), first = times[0].s;
    return { p: best <= goal ? 1 : (first - best) / (first - goal), text: `Best ${clock(best)}, goal ${clock(goal)}` };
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
    .map(([id, name]) => `<button data-act="tab" data-id="${id}" ${tab === id ? 'aria-current="page"' : ''}>${name}</button>`).join('');
  $('#banner').innerHTML = banner();
  view.innerHTML = { today: viewToday, board: viewBoard, progress: viewProgress, review: viewReview }[tab]();
  if (tab === 'progress') drawCharts();
}
/* Every page starts with the same row of cells, sitting on the four columns */
const top4 = cells => `<div class="top"><button class="cell ink" data-act="settings">Settings</button>${cells}</div>`;
const arrows = (act, off, prev, next) => `<div class="cell split"><button data-act="${act}" data-n="-1" aria-label="${prev}">${icon('left')}</button><button data-act="${act}" data-n="1" aria-label="${next}" ${off ? 'disabled' : ''}>${icon('right')}</button></div>`;

function banner() {
  const box = (text, act, label) => `<div class="banner">${text}${act ? `<button data-act="${act}">${label}</button>` : ''}</div>`;
  if (example) return box("This is example data. Nothing you change here is kept.", 'example-off', 'Start with my own');
  if (window.LAP_PREVIEW) return box("This is a preview, so nothing you enter is kept. Install Lap on your Home Screen to use it for real.", 'example-on', 'Back to example data');
  if (!canSave) return box("This browser isn't letting Lap save, so entries disappear when you close it. Open Lap from your Home Screen instead of a private tab or preview.");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (ios && !installed) return box("Add Lap to your Home Screen before you log anything: tap Share, then Add to Home Screen. What you enter here in the browser may not carry over.");
  const since = state.lastBackup || firstUse();
  if (tab === 'today' && since && daysBetween(since, today()) >= 14) return box(state.lastBackup ? `Your last backup was ${daysBetween(since, today())} days ago.` : "You haven't saved a backup yet. If the app is removed, your data goes with it.", 'export', 'Save a backup');
  return '';
}

const relDay = d => d === today() ? 'Today' : d === addDays(today(), -1) ? 'Yesterday' : dateText(d, { year: 'numeric' });
const taskRow = t => `<li><button class="row" role="checkbox" aria-checked="${isDone(day, t.id)}" data-act="task" data-id="${esc(t.id)}"><span class="say"><span class="strike">${esc(t.text)}</span>${t.plan ? `<small>${esc(t.plan)}</small>` : ''}</span><span class="dot">${icon('check')}</span></button></li>`;
const notToday = () => { const rest = activeTasks().filter(t => !tasksOn(today()).includes(t)); return rest.length ? `Not today: ${rest.map(t => `${esc(t.text)} (${daysText(daysOf(t, today()))})`).join(', ')}.` : ''; };
/* The one thing you chose in last week's review, in front of you every day of this week */
const changeFor = d => state.reviews[addDays(monday(d), -7)]?.change?.trim() || '';
function weekChange(isToday) {
  const text = changeFor(day);
  if (text) return `<div class="promise change"><div><p>${monday(day) === monday(today()) ? "This week's change" : "That week's change"}</p>${isToday ? '<button class="cell" data-act="change">Edit</button>' : ''}</div><p class="serif">${esc(text)}</p></div>`;
  return isToday ? '<p class="pad under"><button class="link" data-act="change">Choose one thing to change this week</button></p>' : '';
}
function paintTasks() {
  $('[data-count]').textContent = taskCount(day);
  const edit = $('[data-edit-tasks]'); if (edit) edit.hidden = !activeTasks().length;
}
const taskAdd = () => `<form class="add" data-form="task-add"><input name="text" maxlength="200" autocomplete="off" enterkeyhint="done" placeholder="Add a daily task" aria-label="Add a daily task"><button class="dot go" aria-label="Add">${icon('plus')}</button></form>`;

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
  const list = tasksOn(day), started = Object.keys(state.days).length || state.tasks.length;
  return `${top4(arrows('day', isToday, 'Previous day', 'Next day'))}
  <header class="title day"><div><h1>${dateText(day, { weekday: 'long' })} <span>${dateText(day, { day: 'numeric', month: 'long' })}</span></h1><p>${isToday ? (list.length ? '' : 'Today') : relDay(day)} <span data-count>${taskCount(day)}</span></p></div></header>
  ${weekChange(isToday)}
  ${isToday || list.length ? `<section class="first"><div class="sec"><h2>Daily tasks</h2>${isToday ? `<button class="cell" data-act="tasks" data-edit-tasks ${activeTasks().length ? '' : 'hidden'}>Edit or delete</button>` : ''}</div>
    <div class="paper"><ul class="rows" data-tasks>${list.map(taskRow).join('')}</ul>${isToday ? taskAdd() : ''}</div>
    ${!isToday ? '' : !activeTasks().length ? '<p class="pad under muted">Write each one once. It comes back every morning, ready to cross out again.</p>' : notToday() ? `<p class="pad under muted">${notToday()}</p>` : ''}</section>` : ''}
  <section>${ms.length ? '<div class="sec"><h2>Numbers</h2></div>' : ''}<div class="lanes">${ms.map(m => {
    const v = valueOn(day, m.id);
    return `<div class="lane" data-lane="${esc(m.id)}">
      <div class="lane-name"><h3>${esc(m.name)}</h3><p data-sum></p></div>
      <div class="stepper">
        <input inputmode="decimal" enterkeyhint="done" autocomplete="off" data-metric="${esc(m.id)}" aria-label="${esc(m.name)}${m.unit ? ' in ' + esc(m.unit) : ''}" value="${v === undefined ? '' : plain(v)}" placeholder="0" class="${v === undefined ? 'empty' : ''}">
        <button data-act="bump" data-id="${esc(m.id)}" data-n="-1" aria-label="Less ${esc(m.name)}">${icon('minus')}</button>
        <button data-act="bump" data-id="${esc(m.id)}" data-n="1" aria-label="More ${esc(m.name)}">${icon('plus')}</button>
      </div>
      <div class="track"><i></i>${current ? `<b style="left:${pace * 100}%"></b>` : ''}</div>
    </div>`;
  }).join('')}</div>
  ${ms.length ? (current ? `<p class="key muted"><i></i>Where you'd be at an even pace</p>` : '') : `<p class="pad"><button class="link" data-act="settings">Choose numbers to track</button></p>`}</section>
  <section><div class="sec"><h2>${isToday ? 'Next steps' : 'Steps finished'}</h2></div>
    ${steps.length ? `<ul class="plan">${steps.map(({ g, s }) => stepRow(g, s, true)).join('')}</ul>`
      : `<p class="pad muted">${!isToday ? 'None on this day.' : state.goals.length ? 'Your goals have no open steps.' : 'Add a goal and its next step shows up here.'}</p>${isToday ? `<p class="pad"><button class="link" data-act="${state.goals.length ? 'tab' : 'goal-new'}" data-id="board">${state.goals.length ? 'Go to your board' : 'Add a goal'}</button></p>` : ''}`}
  </section>
  <section class="pad"><label class="f"><h2>Note</h2><small>Anything worth remembering when you review the week</small>
    <textarea data-note rows="2">${esc(state.days[day]?.note)}</textarea></label></section>
  ${!example && !started ? `<section class="pad"><p class="muted">Want to see it in use first?</p><button class="link" data-act="example-on">Open example data</button></section>` : ''}`;
}

const fit = el => { const n = el.value.length; el.style.fontSize = n < 4 ? '' : n < 5 ? '54px' : n < 7 ? '42px' : '27px'; };     // long numbers get smaller
function paintLanes() {
  const mon = monday(day), current = mon === monday(today());
  for (const el of document.querySelectorAll('[data-lane]')) {
    const m = state.metrics.find(x => x.id === el.dataset.lane), sum = weekSum(mon, m.id);
    $('[data-sum]', el).textContent = `${fmt(sum)} of ${withUnit(m.target, m.unit)} ${current ? 'this week' : 'that week'}`;
    $('.track i', el).style.width = Math.min(100, sum / m.target * 100) + '%';
    fit($('input', el));
  }
}

function stepRow(g, s, showGoal) {
  if (!showGoal && editingStep === s.id) return `<li><form class="step-form" data-form="step-edit" data-goal="${esc(g.id)}" data-id="${esc(s.id)}">
    <label class="f">Step<input class="in" name="text" maxlength="300" required value="${esc(s.text)}"></label>
    <label class="f">Due <input class="in" type="date" name="due" value="${s.due}"></label>
    <div class="row-btns" style="margin-top:18px"><button class="btn">Save step</button><button type="button" class="btn quiet" data-act="step-del" data-goal="${esc(g.id)}" data-id="${esc(s.id)}">Delete step</button></div></form></li>`;
  const late = s.due && !s.done && s.due < today();
  const when = s.due && !s.done ? (late ? `Was due ${short(s.due)}` : `Due ${s.due === today() ? 'today' : short(s.due)}`) : !showGoal && s.done ? `Finished ${short(s.done)}` : '';
  return `<li class="step ${showGoal ? 'hung' : ''}" data-done="${!!s.done}">
    ${showGoal ? pic(g, 'thumb') : ''}
    <button class="step-body" data-act="${showGoal ? 'goal' : 'step-edit'}" data-id="${esc(showGoal ? g.id : s.id)}"><span class="say"><span class="strike">${esc(s.text)}</span></span>${showGoal ? `<small>${esc(g.title)}</small>` : ''}${when ? `<small class="${late ? 'late' : ''}">${when}</small>` : ''}</button>
    <button class="tick" role="checkbox" aria-checked="${!!s.done}" aria-label="${esc(s.text)}" data-act="tick" data-goal="${esc(g.id)}" data-id="${esc(s.id)}"><span class="dot">${icon('check')}</span></button></li>`;
}

/* The picture turns from grey to colour from the bottom up; without a picture it is a canvas being filled */
function pic(g, cls = '') {
  const { p } = goalProgress(g), src = photos[g.id];
  return `<span class="pic ${cls} ${src ? '' : 'plain'}" style="--p:${p * 100}%">
    ${src ? `<img class="base" src="${esc(src)}" alt=""><span class="lit"><img src="${esc(src)}" alt=""></span>` : '<span class="lit"></span>'}
    ${cls === 'thumb' ? '' : `<b>${p >= 1 ? icon('check') : pct(p) + '%'}</b>`}</span>`;
}
function dueText(g, tile) {
  if (!g.due) return '';
  const n = daysBetween(today(), g.due), by = `by ${short(g.due)}`;
  if (goalProgress(g).p >= 1) return tile ? '' : by;
  return (tile ? '' : by + ', ') + (n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} over` : n === 0 ? 'due today' : `${n} ${n === 1 ? 'day' : 'days'} left`);
}

function viewBoard() {
  const gs = state.goals;
  return `${top4(`<button class="cell c4 go" data-act="goal-new">New goal</button>`)}
  <header class="title"><h1>Board</h1>${gs.length ? '<p>Pictures turn to colour<br>as you get closer.</p>' : ''}</header>
  <div class="board">${gs.map(g => `<button class="tile" data-act="goal" data-id="${esc(g.id)}">${pic(g)}
      <span class="cap"><strong>${esc(g.title)}</strong><small>${esc(goalProgress(g).text)}</small>${dueText(g, true) ? `<small>${dueText(g, true)}</small>` : ''}</span></button>`).join('')}
    ${gs.length ? '' : `<button class="tile" data-act="goal-new"><span class="pic plain blank">${icon('plus')}</span><span class="cap"><strong>Add your first goal</strong><small>A picture makes it easier to come back to.</small></span></button>`}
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
  return `${top4([[8, '8 weeks'], [26, '26 weeks']].map(([n, t], i) => `<button class="cell c${i + 3}" data-act="range" data-n="${n}" aria-pressed="${range === n}">${t}</button>`).join(''))}
  <header class="title"><h1>Progress</h1><p>Weekly totals,<br>Monday to Sunday</p></header>
  ${!has ? `<div class="pad"><p>Your graphs start with the first number you log.</p><button class="link" data-act="tab" data-id="today">Log today</button><br><button class="link" data-act="example-on">Open example data</button></div>` : `
  ${metrics().map(m => `<figure class="chart" data-chart="${esc(m.id)}"><div class="chart-top"><h2>${esc(m.name)}</h2><span class="tkey">Target ${withUnit(m.target, esc(m.unit))}</span></div>
    <div class="read" aria-live="polite"><b></b><span></span></div><div class="plot-box"></div>
    <p>${esc(compare(m))}</p>
    <details><summary>Show as table</summary><table><tr><th>Week of</th><th>Total</th><th>Target</th></tr>${weekSeries(m).filter(w => w.v !== null).reverse().map(w => `<tr><td>${short(w.mon)}${w.now ? ', so far' : ''}</td><td>${withUnit(w.v, esc(m.unit))}</td><td>${withUnit(m.target, esc(m.unit))}</td></tr>`).join('')}</table></details>
  </figure>`).join('')}
  <p class="pad muted" style="margin-top:22px">Days you didn't log count as zero. The outlined bar is the week still in progress.</p>`}`;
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
  const W = Math.max(240, box.clientWidth), H = 160, L = 34, top = 12, bottom = 28;
  const max = niceMax(Math.max(m.target, ...data.map(d => d.v || 0))), y = v => top + H - v / max * H;
  const band = (W - L) / data.length, bw = Math.min(24, Math.max(4, band - Math.max(3, band * .3)));
  let sel = picked[m.id]; if (!(sel >= 0 && sel < data.length) || data[sel].v === null) sel = data.length - 1;
  const bar = (d, i) => {
    if (!d.v) return '';
    const inset = d.now ? .75 : 0, x = L + band * i + (band - bw) / 2 + inset, w = bw - inset * 2, h = Math.max(2, top + H - y(d.v)), t = top + H - h;
    return `<rect class="bar ${d.now ? 'now' : ''} ${i === sel ? 'on' : ''}" x="${x}" y="${t}" width="${w}" height="${h}"/>`;
  };
  const every = data.length > 8 ? 6 : 2;
  const labels = data.map((d, i) => (data.length - 1 - i) % every === 0 ? `<text x="${L + band * (i + .5)}" y="${top + H + 23}" text-anchor="${i === data.length - 1 ? 'end' : 'middle'}" ${i === data.length - 1 ? `dx="${Math.min(band / 2, 18)}"` : ''}>${dateText(d.mon, { day: 'numeric', month: 'short' })}</text>` : '').join('');
  box.innerHTML = `<svg class="plot" viewBox="0 0 ${W} ${top + H + bottom}" tabindex="0" role="img" aria-label="${esc(m.name)}, weekly totals. Use the left and right arrow keys to read each week.">
    ${[0, max / 2, max].map(t => `<line class="grid" x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4.5}" text-anchor="end">${fmt(t)}</text>`).join('')}
    ${data.map(bar).join('')}
    <line class="goal" x1="${L}" x2="${W}" y1="${y(m.target)}" y2="${y(m.target)}"/>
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
/* One line per daily task, one square per day */
function ledger(mon) {
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(mon, i)), past = days.filter(d => d <= today()), on = Object.fromEntries(past.map(d => [d, tasksOn(d)]));
  const list = state.tasks.filter(t => past.some(d => on[d].includes(t)));
  if (!list.length) return '';
  const due = past.reduce((n, d) => n + on[d].length, 0), done = past.reduce((n, d) => n + on[d].filter(t => isDone(d, t.id)).length, 0);
  return `<section class="pad"><h2>Daily tasks</h2><div class="paper"><table class="ledger"><tr><th>${done} of ${due} done</th>${days.map(d => `<th><abbr title="${dateText(d, { weekday: 'long' })}">${dateText(d, { weekday: 'narrow' })}</abbr></th>`).join('')}</tr>
    ${list.map(t => `<tr><td>${esc(t.text)}</td>${days.map(d => { const k = !on[d]?.includes(t) ? '' : isDone(d, t.id) ? 'yes' : 'no'; return `<td>${k ? `<i class="${k}"></i><span class="vh">${k === 'yes' ? 'done' : 'not done'}</span>` : ''}</td>`; }).join('')}</tr>`).join('')}</table></div></section>`;
}
function viewReview() {
  const end = addDays(week, 6), prev = addDays(week, -7), r = state.reviews[week] || {}, before = state.reviews[prev];
  const now = week === monday(today()), first = firstLog();
  const steps = state.goals.flatMap(g => g.steps.filter(s => s.done >= week && s.done <= end).map(s => ({ g, s })));
  const notes = []; for (let i = 0; i < 7; i++) { const d = addDays(week, i); if (state.days[d]?.note) notes.push([d, state.days[d].note]); }
  const past = Object.keys(state.reviews).filter(w => w !== week && hasReview(state.reviews[w])).sort().reverse();
  const elapsed = now ? daysBetween(week, today()) + 1 : 7;
  const field = (k, title, hint) => `<label class="f">${title}${hint ? `<small style="display:block">${hint}</small>` : ''}<textarea data-review="${k}" rows="3">${esc(r[k])}</textarea></label>`;
  return `${top4(arrows('week', now, 'Previous week', 'Next week'))}
  <header class="title"><h1>${weekName(week).replace('Week of ', 'Week of<br>')}</h1><p>From ${dateText(week, { day: 'numeric', month: 'long' })}<br>to ${dateText(end, { day: 'numeric', month: 'long' })}</p></header>
  ${before?.change ? `<div class="promise"><p>The week before, you decided to change this</p><p class="serif">${esc(before.change)}</p></div>` : ''}
  ${ledger(week)}
  <section class="pad"><h2>Numbers</h2><table><tr><th>Logged ${loggedDays(week)} of ${elapsed} ${elapsed === 1 ? 'day' : 'days'}</th><th>Total</th><th>Target</th><th>Week before</th></tr>
  ${metrics().map(m => `<tr><td>${esc(m.name)}</td><td><b>${withUnit(weekSum(week, m.id), esc(m.unit))}</b></td><td>${withUnit(m.target, esc(m.unit))}</td><td>${first && addDays(prev, 6) >= first ? withUnit(weekSum(prev, m.id), esc(m.unit)) : 'no data'}</td></tr>`).join('')}</table></section>
  ${steps.length ? `<section class="pad"><h2>Steps finished</h2><ul class="notes">${steps.map(({ g, s }) => `<li>${esc(s.text)}<br><span class="muted">${esc(g.title)}</span></li>`).join('')}</ul></section>` : ''}
  ${notes.length ? `<section class="pad"><h2>Your notes</h2><ul class="notes">${notes.map(([d, n]) => `<li><span class="muted">${dateText(d, { weekday: 'long' })}</span><br>${esc(n)}</li>`).join('')}</ul></section>` : ''}
  <section class="pad"><h2>Look back</h2>
    ${field('worked', 'What worked?')}${field('blocked', 'What got in the way?')}${field('change', 'One thing to change next week', 'You will see this on Today every day next week')}</section>
  ${past.length ? `<section class="pad past"><h2>Earlier reviews</h2>${past.map(w => `<button data-act="week-go" data-id="${w}"><b>${weekName(w)}</b>${['worked', 'blocked', 'change'].map((k, i) => state.reviews[w][k] ? `<span>${['Worked', 'In the way', 'Change'][i]}: ${esc(state.reviews[w][k])}</span>` : '').join('')}</button>`).join('')}</section>` : ''}`;
}

/* ---------- Sheets ---------- */
function openSheet(v) {
  sheetView = v; editingStep = null; editingTask = null; formPhoto = undefined;
  drawSheet();
  if (!sheet.open) { sheet.showModal(); document.documentElement.style.overflow = 'hidden'; }
  sheet.scrollTop = 0;
}
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('close', () => { document.documentElement.style.overflow = ''; document.body.append(toastEl); sheetView = null; render(); paintLanes(); });

const redrawSheet = () => { const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; };
function drawSheet() {
  sheetIn.innerHTML = { goal: sheetGoal, form: sheetForm, settings: sheetSettings, tasks: sheetTasks, change: sheetChange }[sheetView.type]();
}
const bar = (left, leftAct, right = '') => `<div class="top stuck"><button type="button" class="cell ink" data-act="${leftAct}">${left}</button>${right}</div>`;

function sheetTasks() {
  const list = activeTasks();
  return `${bar('Done', 'close')}<header class="title"><h1 id="sheet-title">Daily tasks</h1><p>Changes save as you type.</p></header>
  <div class="paper"><ul class="rows">${list.map((t, i) => { const days = daysOf(t, today()), open = editingTask === t.id; return `<li class="edit"><input data-task="${esc(t.id)}" maxlength="200" autocomplete="off" enterkeyhint="done" aria-label="Daily task" value="${esc(t.text)}">
    ${open ? `<fieldset><legend>Days</legend><span class="days">${WEEK.map(n => `<button type="button" data-act="task-day" data-id="${esc(t.id)}" data-n="${n}" aria-pressed="${days.includes(n)}" aria-label="${DAY_NAMES[n]}">${DAY_NAMES[n].slice(0, 2)}</button>`).join('')}</span></fieldset>
      <label class="f">When and where <small>Optional</small><input class="in" data-plan="${esc(t.id)}" maxlength="120" autocomplete="off" enterkeyhint="done" value="${esc(t.plan || '')}" placeholder="After breakfast, in the kitchen"></label>`
      : `<p class="muted">${daysText(days)}${t.plan ? `<br>${esc(t.plan)}` : ''}</p>`}
    <div><button class="cell" data-act="task-plan" data-id="${esc(t.id)}" aria-expanded="${open}">${open ? 'Close' : 'Days and plan'}</button><button class="cell" data-act="task-up" data-id="${esc(t.id)}" aria-label="Move ${esc(t.text)} up" ${i ? '' : 'disabled'}>Move up</button><button class="cell" data-act="task-del" data-id="${esc(t.id)}" aria-label="Delete ${esc(t.text)}">Delete</button></div></li>`; }).join('')}</ul>
  ${taskAdd()}</div><p class="pad under muted" style="padding-bottom:60px">Deleting a task or changing its days keeps earlier days as they were.</p>`;
}

/* Saved as "one thing to change next week" in last week's review, so both places show the same text */
function sheetChange() {
  return `${bar('Done', 'close')}<div class="sheet-body"><h1 id="sheet-title">This week</h1>
    <label class="f">One thing to change this week<small style="display:block">It stays at the top of Today until Sunday. Changes save as you type.</small><textarea data-change rows="3" placeholder="No phone until the first task is done">${esc(state.reviews[addDays(monday(today()), -7)]?.change)}</textarea></label></div>`;
}

function sheetGoal() {
  const g = state.goals.find(x => x.id === sheetView.id), prog = goalProgress(g);
  const open = g.steps.filter(s => !s.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9')), done = g.steps.filter(s => s.done).sort((a, b) => b.done.localeCompare(a.done));
  return `${bar('Close', 'close', `<button class="cell c4" data-act="goal-form" data-id="${esc(g.id)}">Edit</button>`)}
  ${pic(g, 'big')}<div class="sheet-body">
    <h1 id="sheet-title">${esc(g.title)}</h1>
    ${g.why ? `<p style="margin-top:10px">${esc(g.why)}</p>` : ''}
    <p class="muted" style="margin-top:8px">${esc(prog.text)}${g.mode.startsWith('m:') ? ` logged since ${short(g.created)}` : ''}${g.due ? `<br>${dueText(g)}` : ''}</p>
    ${g.mode === 'number' ? `<form data-form="number" data-goal="${esc(g.id)}"><label class="f">Where are you now?<div style="display:flex;gap:14px;align-items:end"><input class="in" inputmode="decimal" name="current" value="${plain(g.current)}" autocomplete="off" enterkeyhint="done"><button class="btn">Update</button></div></label></form>` : ''}
    ${g.mode === 'time' ? timesOf(g) : ''}
    <section><h2>Plan</h2><ul class="plan">${[...open, ...done].map(s => stepRow(g, s)).join('')}</ul>
      <form class="addstep" data-form="step-add" data-goal="${esc(g.id)}">
        <label class="f">Add a step<input class="in" name="text" maxlength="300" autocomplete="off" enterkeyhint="done" placeholder="Something you can finish in one go"></label>
        <label class="f">Due <small>Optional</small><input class="in" type="date" name="due"></label>
        <button class="btn quiet wide" style="margin-top:20px">Add step</button></form></section>
    <section class="row-btns" style="gap:24px">${state.goals[0] !== g ? `<button class="link" data-act="goal-top" data-id="${esc(g.id)}">Move to top of board</button>` : ''}<button class="link" data-act="goal-del" data-id="${esc(g.id)}">Delete goal</button></section>
  </div>`;
}

/* Hours, minutes and seconds as separate fields: the iPhone number pad has no colon */
const clockFields = (name, sec) => `<span class="clock">${[['h', 'hours', sec ? Math.floor(sec / 3600) || '' : ''], ['m', 'min', sec ? Math.floor(sec % 3600 / 60) : ''], ['s', 'sec', sec ? pad(Math.round(sec % 60)) : '']]
  .map(([k, t, v]) => `<label><input class="in" name="${name}-${k}" inputmode="numeric" maxlength="3" autocomplete="off" value="${v}" placeholder="0"><small>${t}</small></label>`).join('')}</span>`;
const readClock = (f, name) => ['h', 'm', 's'].reduce((sum, k, i) => sum + (parseInt(f.elements[`${name}-${k}`]?.value, 10) || 0) * [3600, 60, 1][i], 0);

function timesOf(g) {
  const times = g.times || [], best = times.length ? bestTime(g) : 0;
  const note = (t, i) => [short(t.d), t.s === best ? 'your best' : '', i ? (t.s === times[i - 1].s ? 'same as before' : `${clock(Math.abs(t.s - times[i - 1].s))} ${t.s < times[i - 1].s ? 'faster' : 'slower'} than before`) : 'first time'].filter(Boolean).join(', ');
  return `<section><h2>Times</h2>
    ${times.length ? `<p>${best <= g.timeTarget ? `You did it: ${clock(best)}.` : `${clock(best - g.timeTarget)} still to cut from your best.`}</p>` : ''}
    <form data-form="time-add" data-goal="${esc(g.id)}"><fieldset><legend>Add a time</legend>${clockFields('new', 0)}</fieldset><button class="btn wide" style="margin-top:14px">Add time</button></form>
    <ul class="plan" style="margin-top:20px">${times.map((t, i) => `<li class="time"><div><b>${clock(t.s)}</b><small>${note(t, i)}</small></div><button class="cell" data-act="time-del" data-goal="${esc(g.id)}" data-id="${esc(t.id)}" aria-label="Delete ${clock(t.s)}">Delete</button></li>`).reverse().join('')}</ul></section>`;
}

function sheetForm() {
  const g = state.goals.find(x => x.id === sheetView.id) || { title: '', why: '', due: '', mode: 'steps', target: '', unit: '' };
  const src = formPhoto === undefined ? photos[g.id] : formPhoto;
  const opts = [['steps', 'Steps I tick off'], ['number', 'A number I update'], ['time', 'A time I want to beat'], ...state.metrics.filter(m => !m.archived || g.mode === 'm:' + m.id).map(m => ['m:' + m.id, `Total ${m.name.toLowerCase()} from my check-ins`])];
  return `<form data-form="goal" data-id="${esc(g.id || '')}" novalidate>
  ${bar('Cancel', g.id ? 'goal-back' : 'close', '<button class="cell c4 go">Save</button>')}
  <div class="sheet-body"><h1 id="sheet-title">${g.id ? 'Edit goal' : 'New goal'}</h1>
    <div data-photo-box style="margin-top:18px">${photoBox(src)}</div>
    <label class="f">Goal<input class="in" name="title" maxlength="200" autocomplete="off" value="${esc(g.title)}" placeholder="Run a half marathon"></label><p class="err" data-err="title" hidden>Give the goal a name.</p>
    <label class="f">Why it matters <small>Optional</small><textarea name="why" rows="2" maxlength="1000">${esc(g.why)}</textarea></label>
    <label class="f">Finish by <small>Optional</small><input class="in" type="date" name="due" value="${esc(g.due)}"></label>
    <label class="f">Measure progress by<select class="in" name="mode">${opts.map(([v, t]) => `<option value="${esc(v)}" ${g.mode === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <div data-time ${g.mode === 'time' ? '' : 'hidden'}><fieldset><legend>Time to beat</legend>${clockFields('goal', g.timeTarget)}</fieldset><p class="err" data-err="time" hidden>Enter the time you want to beat.</p>
      ${g.times?.length ? '' : `<fieldset><legend>Your time now <small>Optional</small></legend>${clockFields('start', 0)}</fieldset>`}</div>
    <div class="pair" data-target ${['steps', 'time'].includes(g.mode) ? 'hidden' : ''}><label class="f">Target<input class="in" inputmode="decimal" name="target" autocomplete="off" value="${g.target ? plain(g.target) : ''}" placeholder="500"></label>
      <label class="f" data-unit style="${g.mode === 'number' ? '' : 'display:none'}">Unit<input class="in" name="unit" maxlength="10" autocomplete="off" value="${esc(g.unit)}" placeholder="km"></label></div><p class="err" data-err="target" hidden>Enter a target above zero.</p>
    <button class="btn wide" style="margin-top:26px">${g.id ? 'Save goal' : 'Add goal'}</button>
    ${g.id ? `<button type="button" class="link" style="margin-top:14px" data-act="goal-del" data-id="${esc(g.id)}">Delete goal</button>` : ''}
  </div></form>`;
}
const photoBox = src => `${src ? `<span class="pic big"><img src="${esc(src)}" alt="Goal picture"></span>` : ''}
  <div class="row-btns" style="gap:22px"><label class="link" style="display:inline-flex;align-items:center;cursor:pointer">${src ? 'Change picture' : 'Add a picture'}<input type="file" accept="image/*" data-photo style="position:absolute;width:1px;height:1px;opacity:0"></label>${src ? '<button type="button" class="link" data-act="photo-del">Remove picture</button>' : ''}</div>`;

function sheetSettings() {
  const ms = metrics();
  return `${bar('Done', 'close')}<div class="sheet-body"><h1 id="sheet-title">Settings</h1>
  <section><h2>Numbers</h2><p class="muted">Two or three numbers is plenty. Changes save as you type.</p>
  ${ms.map(m => `<div class="metric-form" data-mid="${esc(m.id)}">
    <label class="f">Name<input class="in" data-mf="name" maxlength="40" autocomplete="off" value="${esc(m.name)}"></label>
    <div class="pair"><label class="f">Weekly target<input class="in" data-mf="target" inputmode="decimal" autocomplete="off" value="${plain(m.target)}"></label><label class="f">Unit<input class="in" data-mf="unit" maxlength="10" autocomplete="off" value="${esc(m.unit)}" placeholder="none"></label></div>
    <div class="pair" style="align-items:end"><label class="f">Each tap adds<input class="in" data-mf="step" inputmode="decimal" autocomplete="off" value="${plain(m.step)}"></label><button class="link" style="min-height:48px" data-act="metric-del" data-id="${esc(m.id)}">Stop tracking</button></div></div>`).join('')}
  ${ms.length < 4 ? `<button class="btn quiet wide" style="margin-top:18px" data-act="metric-add">Track another number</button>` : ''}</section>
  <section><h2>Daily tasks</h2><p class="muted">The list you cross out every day.</p><button class="link" data-act="tasks">Edit or delete tasks</button></section>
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
const dayRec = d => { const r = state.days[d] ||= { m: {}, note: '' }; r.t ||= []; return r; };
const tidy = d => { const r = state.days[d]; if (r && !r.note && !Object.keys(r.m).length && !r.t?.length) delete state.days[d]; };
const taskOf = id => state.tasks.find(t => t.id === id);
const refresh = () => { render(); paintLanes(); };

function setReview(w, key, text) {
  (state.reviews[w] ||= { worked: '', blocked: '', change: '' })[key] = text;
  if (!hasReview(state.reviews[w])) delete state.reviews[w];
  save();
}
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
    const input = $(`[data-metric="${CSS.escape(id)}"]`); input.value = plain(v); input.classList.remove('empty'); fit(input);
  },
  task(b) {
    const r = dayRec(day), id = b.dataset.id, on = !r.t.includes(id);
    r.t = on ? [...r.t, id] : r.t.filter(x => x !== id); tidy(day); save();
    b.setAttribute('aria-checked', on); paintTasks();
  },
  tasks() { openSheet({ type: 'tasks' }); },
  change() { openSheet({ type: 'change' }); $('[data-change]').focus(); },
  'task-plan'(b) { editingTask = editingTask === b.dataset.id ? null : b.dataset.id; redrawSheet(); $(`[data-act=task-plan][data-id="${CSS.escape(b.dataset.id)}"]`)?.focus({ preventScroll: true }); },
  'task-day'(b) {
    const t = taskOf(b.dataset.id), n = +b.dataset.n, now = daysOf(t, today()), days = WEEK.filter(x => (x === n) !== now.includes(x));
    if (!days.length) return toast('Keep at least one day.');
    const before = (t.sched || []).filter(x => x.from < today());
    t.sched = [...before, { from: today(), days }];
    if (!before.length && days.length === 7) delete t.sched;
    save(); b.setAttribute('aria-pressed', days.includes(n));
  },
  'task-up'(b) {
    const list = activeTasks(), t = taskOf(b.dataset.id), before = list[list.indexOf(t) - 1]; if (!before) return;
    state.tasks = state.tasks.filter(x => x !== t); state.tasks.splice(state.tasks.indexOf(before), 0, t); save();
    const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y;
  },
  'task-del'(b) {
    const undo = snapshot(), t = taskOf(b.dataset.id);
    if (t.created >= today()) { state.tasks = state.tasks.filter(x => x !== t); for (const d in state.days) if (isDone(d, t.id)) { state.days[d].t = state.days[d].t.filter(x => x !== t.id); tidy(d); } }
    else t.ended = today();
    save(); const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; toast('Task deleted.', undo);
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
  'time-del'(b) { const undo = snapshot(), g = goalOf(b.dataset.goal); g.times = g.times.filter(t => t.id !== b.dataset.id); save(); const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; toast('Time deleted.', undo); },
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
  else if ('task' in d) { if (t.value.trim()) { taskOf(d.task).text = t.value.trim(); save(); } }
  else if ('note' in d) { dayRec(day).note = t.value; tidy(day); save(); }
  else if ('plan' in d) { const x = taskOf(d.plan); if (t.value.trim()) x.plan = t.value.trim(); else delete x.plan; save(); }
  else if ('review' in d) setReview(week, d.review, t.value);
  else if ('change' in d) setReview(addDays(monday(today()), -7), 'change', t.value);
  else if ('mf' in d) {
    const m = state.metrics.find(x => x.id === t.closest('[data-mid]').dataset.mid);
    if (d.mf === 'name') { if (t.value.trim()) m.name = t.value.trim(); }
    else if (d.mf === 'unit') m.unit = t.value.trim();
    else { const n = toNum(t.value); if (n) m[d.mf] = n; }
    save();
  } else if (t.name === 'mode') {
    $('[data-target]').hidden = ['steps', 'time'].includes(t.value); $('[data-time]').hidden = t.value !== 'time';
    $('[data-unit]').style.display = t.value === 'number' ? '' : 'none';
  }
});
document.addEventListener('change', async e => {
  const t = e.target, d = t.dataset;
  if ('metric' in d) { const v = valueOn(day, d.metric); t.value = v === undefined ? '' : plain(v); fit(t); }
  else if ('mf' in d) { const m = state.metrics.find(x => x.id === t.closest('[data-mid]').dataset.mid); t.value = typeof m[d.mf] === 'number' ? plain(m[d.mf]) : m[d.mf]; }
  else if ('task' in d) t.value = taskOf(d.task).text;
  else if ('photo' in d && t.files[0]) { try { formPhoto = await shrink(t.files[0]); $('[data-photo-box]').innerHTML = photoBox(formPhoto); } catch { toast("That file couldn't be read as a picture. Try a JPEG or PNG."); } }
  else if ('import' in d && t.files[0]) { await importData(t.files[0]); t.value = ''; }     // so the same file can be picked again
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && ['metric', 'task', 'plan'].some(k => k in (e.target.dataset || {}))) e.target.blur(); });
document.addEventListener('focusin', e => { if ('metric' in (e.target.dataset || {}) || e.target.closest?.('.clock')) setTimeout(() => e.target.select?.(), 0); });

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, d = f.dataset, val = n => (f.elements[n]?.value || '').trim();
  if (d.form === 'task-add') {
    if (!val('text')) return f.elements.text.focus();
    const t = { id: uid(), text: val('text'), created: today() }; state.tasks.push(t); save();
    if (sheet.open) { drawSheet(); $('[data-form=task-add] input', sheetIn).focus(); return; }
    /* The row is added in place, so the keyboard stays open for the next task */
    $('[data-tasks]').insertAdjacentHTML('beforeend', taskRow(t)); f.reset(); f.elements.text.focus();
    paintTasks(); f.scrollIntoView({ block: 'nearest' });
  } else if (d.form === 'step-add') {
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
  } else if (d.form === 'time-add') {
    const g = goalOf(d.goal), sec = readClock(f, 'new'), from = goalProgress(g).p;
    if (!sec) { toast('Enter minutes and seconds.'); return f.elements['new-m'].focus(); }
    g.times = [...(g.times || []), { id: uid(), d: today(), s: sec }]; save(); document.activeElement.blur();
    const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; raise(from, goalProgress(g).p);
    toast(from < 1 && goalProgress(g).p >= 1 ? `${g.title}: done.` : 'Time added.');
  } else if (d.form === 'goal') {
    const mode = val('mode'), target = toNum(val('target')) || 0, goalTime = readClock(f, 'goal'), startTime = readClock(f, 'start'), bad = { title: !val('title'), target: !['steps', 'time'].includes(mode) && !target, time: mode === 'time' && !goalTime };
    for (const k in bad) $(`[data-err=${k}]`, f).hidden = !bad[k];
    if (bad.title || bad.target || bad.time) return f.elements[bad.title ? 'title' : bad.target ? 'target' : 'goal-m'].focus();
    let g = goalOf(d.id);
    if (!g) { g = { id: uid(), created: today(), current: 0, steps: [] }; state.goals.push(g); }
    Object.assign(g, { title: val('title'), why: val('why'), due: val('due'), mode, target, unit: val('unit') });
    if (goalTime) g.timeTarget = goalTime;
    if (startTime && mode === 'time') g.times = [...(g.times || []), { id: uid(), d: today(), s: startTime }];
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
    const saved = await save(true); closeSheet(); refresh();
    toast(saved ? 'Backup restored.' : "The backup is open, but this phone didn't save it. Free up space, then restore it again.", undo);
  } catch { toast("That isn't a Lap backup. Pick the .json file you saved from this app."); }
}

/* ---------- Example data (never stored) ---------- */
function makeExample() {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const s = fresh(), t = today(), ago = n => addDays(t, -n), notes = { 1: 'Phone in another room before lunch. Best block of the week.', 3: 'Slept badly, skipped the gym.', 8: 'Two meetings ate the morning.', 10: 'Long run felt easy.' };
  for (let i = 146; i >= 0; i--) {
    const d = ago(i), wd = (toDate(d).getDay() + 6) % 7, grow = 1 - i / 146, dip = i > 52 && i < 67 ? .35 : 1, wknd = wd > 4;
    if (i && rnd() < .1) continue;
    s.days[d] = { m: { focus: Math.round((wknd ? .8 : 1.7 + grow * 1.3) * dip * (.6 + rnd() * .8) * 2) / 2, workouts: rnd() < (.42 + grow * .2) * dip ? 1 : 0 }, note: notes[i] || '' };
  }
  s.tasks = [['Make the bed', .92], ['Read 20 pages', .7, 'In bed, before sleep'], ['No phone before nine', .55], ['Gym', .85, 'Straight after work', [0, 2, 4]], ['Plan tomorrow', .62]].map(([text, p, plan, days], i) => ({ id: 'd' + i, text, created: ago(146), p, ...(plan ? { plan } : {}), ...(days ? { sched: [{ from: ago(146), days }] } : {}) }));
  for (let i = 0; i < 147; i++) { const d = s.days[ago(i)]; if (d) d.t = s.tasks.filter((x, n) => daysOf(x, ago(i)).includes(weekday(ago(i))) && (i ? rnd() < x.p : n < 2)).map(x => x.id); }
  s.tasks.forEach(x => delete x.p);
  const step = (text, done, due = '') => ({ id: uid(), text, due, done });
  s.goals = [
    { id: 'e1', title: 'Run a half marathon', why: 'Finish one before my next birthday.', due: addDays(t, 117), mode: 'steps', current: 0, target: 0, unit: '', created: ago(120), steps: [step('Run 5 km without stopping', ago(96)), step('Run 10 km', ago(58)), step('Buy proper shoes', ago(44)), step('Run 15 km', ago(2)), step('Register for the race', null, addDays(t, 5)), step('Run 18 km', null, addDays(t, 30))] },
    { id: 'e2', title: 'Read 12 books', why: '', due: addDays(t, 60), mode: 'number', current: 9, target: 12, unit: 'books', created: ago(140), steps: [] },
    { id: 'e3', title: 'Launch my portfolio site', why: 'Something to show when I apply for work.', due: addDays(t, 24), mode: 'steps', current: 0, target: 0, unit: '', created: ago(40), steps: [step('Pick three projects', ago(20)), step('Write the project texts', null, ago(1)), step('Build the pages', null), step('Ask two people to test it', null)] },
    { id: 'e4', title: '300 focused hours', why: '', due: '', mode: 'm:focus', current: 0, target: 300, unit: '', created: ago(146), steps: [] },
    { id: 'e5', title: 'Run 5 km under 25 minutes', why: '', due: '', mode: 'time', current: 0, target: 0, unit: '', created: ago(90), steps: [], timeTarget: 1500, times: [[88, 1784], [61, 1702], [33, 1716], [9, 1621]].map(([n, sec], i) => ({ id: 't' + i, d: ago(n), s: sec })) }
  ];
  const mon = monday(t);
  s.reviews[addDays(mon, -7)] = { worked: 'Planning the next day the evening before.', blocked: 'Checking messages first thing.', change: 'No phone until the first focus block is done.' };
  s.reviews[addDays(mon, -14)] = { worked: 'Training in the morning.', blocked: 'Too many small tasks.', change: 'Plan at most five tasks a day.' };
  /* Two small paintings: plain shapes pushed around by noise and lit like thick paint */
  const paint = b => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" width="640" height="480" preserveAspectRatio="xMidYMid slice"><filter id="p" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".02 .035" numOctaves="3" seed="8" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="18" xChannelSelector="R" yChannelSelector="G" result="a"/>
    <feTurbulence type="fractalNoise" baseFrequency=".16 .07" numOctaves="2" seed="21" result="f"/><feDisplacementMap in="a" in2="f" scale="10" xChannelSelector="G" yChannelSelector="B" result="c"/>
    <feColorMatrix in="f" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0" result="h"/><feDiffuseLighting in="h" surfaceScale="1.6" diffuseConstant="1.13" lighting-color="#fff" result="l"><feDistantLight azimuth="235" elevation="60"/></feDiffuseLighting>
    <feBlend in="c" in2="l" mode="multiply"/></filter><g filter="url(#p)">${b}</g></svg>`);
  const books = [['#6E3B2E', 58, 300], ['#C9B48A', 42, 262], ['#3C4A52', 66, 322], ['#D8CDB8', 36, 280], ['#4B3A35', 54, 306], ['#9A6A45', 46, 250], ['#66705E', 62, 312], ['#7A3A3C', 40, 286], ['#B79A62', 56, 300], ['#2F3D48', 44, 268], ['#8C4B38', 60, 318]];
  let x = 10;
  return { state: s, photos: {
    e1: paint('<rect x="-40" y="-40" width="720" height="560" fill="#B9BDBE"/><rect x="-40" y="-40" width="720" height="110" fill="#A3ABB0"/><rect x="-40" y="120" width="720" height="60" fill="#D3CFC4"/><path d="M-40 232V120H40V96H96V140H150V84H214V150H262V206L300 236Z" fill="#8D8680"/><path d="M-40 236V150H20V136H70V170H128V128H190V190H232V240Z" fill="#A99A86"/><path d="M680 236V70H600V52H530V96H476V130H430V176H392V214L352 236Z" fill="#7C7B7C"/><path d="M680 240V120H628V104H560V150H510V176H452V240Z" fill="#94877A"/><path d="M-40 230H680V520H-40Z" fill="#8F8A86"/><path d="M296 232H350L560 520H60Z" fill="#B5AEA4"/><path d="M318 232H330L372 520H262Z" fill="#CFC8BB"/><path d="M-40 300L250 236-40 420Z" fill="#6F6C6B"/><path d="M680 300L400 236 680 430Z" fill="#767170"/><path d="M430 250Q452 236 470 256L476 330 492 408H470L454 352 436 410H414L428 330Z" fill="#23262C"/><circle cx="451" cy="236" r="15" fill="#B98E74"/><path d="M432 268L408 312 420 318 440 290Z" fill="#23262C"/><path d="M214 262Q226 252 236 264L240 306 248 350H236L226 320 216 350H204L212 306Z" fill="#3A3436"/><circle cx="225" cy="254" r="9" fill="#A98370"/>'),
    e2: paint(`<rect x="-40" y="-40" width="720" height="560" fill="#5B4A40"/><rect x="-40" y="-40" width="720" height="130" fill="#46382F"/>${books.map(([c, w, h]) => { const r = `<rect x="${x}" y="${412 - h}" width="${w}" height="${h}" fill="${c}"/><rect x="${x + w - 9}" y="${412 - h}" width="9" height="${h}" fill="#1C1614" opacity=".45"/><rect x="${x + 4}" y="${412 - h + 36}" width="${w - 14}" height="9" fill="#D9C08A" opacity=".75"/>`; x += w + 3; return r; }).join('')}<rect x="-40" y="410" width="720" height="110" fill="#2E221C"/><rect x="-40" y="410" width="720" height="16" fill="#7B5A40"/>`)
  } };
}

/* ---------- Start ---------- */
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => tab === 'progress' && drawCharts(), 120); });
/* Move on to the new day at midnight, and when the phone wakes the app after days in the background */
function newDay(typingCanWait) {
  if (document.visibilityState !== 'visible' || today() === knownToday) return;
  if (typingCanWait && !sheet.open && /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  const was = knownToday; knownToday = today();
  if (day === was) day = today(); if (week === monday(was)) week = monday(today());
  if (!sheet.open) refresh();
}
document.addEventListener('visibilitychange', () => newDay(false));
setInterval(() => newDay(true), 20000);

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
