import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, collection, query, where,
  onSnapshot, writeBatch, arrayUnion, increment, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import {
  todayStr, addDays, diffDays, parseD, mondayOf, statusOf, cadenceLabel, roomOwner, assigneeOf,
  streakFor, weekCount, eventItems, countdown, parseLines, todoStatus,
  AISLES, guessAisle, parseGroceryList, groceryKey
} from './logic.js';

// ── Firebase ─────────────────────────────────────────────────────────────────
const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
let db;
try {
  db = initializeFirestore(fbApp, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
} catch (e) { db = getFirestore(fbApp); }

// ── State ────────────────────────────────────────────────────────────────────
const S = {
  user: null, homeId: null, home: null, tasks: [], events: [], todos: [], groceries: [], staples: [], history: [],
  view: 'today', roomId: null, eventId: null,
  mineOnly: localStorage.getItem('fl_mine') === '1',
  unsubs: [], profileSynced: false
};

const DEFAULT_ROOMS = [
  { id: 'kitchen', name: 'Kitchen', icon: '🍳' },
  { id: 'bathroom', name: 'Bathroom', icon: '🚿' },
  { id: 'bedroom', name: 'Bedroom', icon: '🛏️' },
  { id: 'living', name: 'Living room', icon: '🛋️' },
  { id: 'laundry', name: 'Laundry', icon: '🧺' }
];
const DEFAULT_TASKS = [
  ['kitchen', 'Wipe counters', 1], ['kitchen', 'Do the dishes', 1], ['kitchen', 'Clean the stovetop', 7],
  ['kitchen', 'Clean the fridge', 30], ['bathroom', 'Wipe sink and mirror', 7], ['bathroom', 'Scrub the toilet', 7],
  ['bathroom', 'Scrub shower or tub', 14], ['bedroom', 'Make the bed', 1], ['bedroom', 'Change the sheets', 7],
  ['living', 'Vacuum', 7], ['living', 'Dust surfaces', 7], ['laundry', 'Wash a load', 7],
  ['laundry', 'Clean the lint trap', 30]
];

// ── Small helpers ────────────────────────────────────────────────────────────
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = (n = 12) => {
  const a = new Uint8Array(n); crypto.getRandomValues(a);
  return [...a].map(x => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join('');
};
const me = () => S.user.uid;
const members = () => S.home.members;
const rooms = () => S.home.rooms || [];
const roomById = id => rooms().find(r => r.id === id);
const nameOf = uid => uid === me() ? 'You' : (S.home.profiles?.[uid]?.name || 'Partner').split(' ')[0];
const whoOf = t => assigneeOf(t, roomById(t.roomId), members(), todayStr());
const homeRef = () => doc(db, 'homes', S.homeId);
const col = n => collection(db, 'homes', S.homeId, n);
const fmtShort = d => parseD(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtLong = d => parseD(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const profile = () => ({ name: S.user.displayName || 'Member', photo: S.user.photoURL || null });

let toastTimer;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
function show(name) {
  for (const id of ['auth', 'setup', 'app']) $('#' + id).classList.toggle('hidden', id !== name);
}
function avatar(uid, cls = '') {
  const p = S.home.profiles?.[uid] || {};
  if (p.photo) return `<img class="av ${cls}" src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">`;
  return `<span class="av ${cls}">${esc((p.name || '?')[0].toUpperCase())}</span>`;
}

// ── Rendering ────────────────────────────────────────────────────────────────
function render() {
  if (!S.home || !S.user) return;
  const ae = document.activeElement;
  const keep = ae && ae.id && ae.closest('#view') ? { id: ae.id, value: ae.value, pos: ae.selectionStart } : null;

  document.querySelectorAll('.tabs button').forEach(b => {
    if (b.dataset.v === S.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('#mineBtn').setAttribute('aria-pressed', String(S.mineOnly));
  $('#meBtn').innerHTML = avatar(me());

  $('#view').innerHTML = S.view === 'rooms' ? renderRooms() : S.view === 'events' ? renderEvents()
    : S.view === 'admin' ? renderAdmin() : S.view === 'groceries' ? renderGroceries() : renderToday();

  if (S.view === 'groceries') updateSuggest();
  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) { el.value = keep.value; el.focus(); try { el.setSelectionRange(keep.pos, keep.pos); } catch (e) { /* not a text field */ } }
  }
}

function taskCard(t, opts = {}) {
  const T = todayStr(), st = statusOf(t, T), who = whoOf(t), room = roomById(t.roomId);
  const cls = ['task', who === me() ? 'mine' : who === 'shared' ? 'shared' : 'theirs'];
  if (st.state === 'done') cls.push('done');
  if (opts.dim && who !== me() && who !== 'shared') cls.push('dim');
  const pin = t.assign === 'alternate' ? '↻ ' : (t.assign && !['room', 'shared'].includes(t.assign) ? '📌 ' : '');
  let due = '';
  if (st.state === 'overdue') due = `<span class="pill over">${-st.delta}d overdue</span>`;
  else if (st.state === 'due') due = '<span class="pill brass">Due today</span>';
  else if (st.state === 'upcoming') due = `<span class="pill quiet">${st.delta === 1 ? 'Tomorrow' : `In ${st.delta}d`}</span>`;
  else if (st.state === 'snoozed') due = `<span class="pill quiet">💤 until ${esc(fmtShort(t.snoozedUntil))}</span>`;
  const isDone = st.state === 'done';
  return `<div class="${cls.join(' ')}">
    <button class="check" data-act="toggle" data-id="${t.id}" aria-label="${isDone ? 'Undo' : 'Mark done'}: ${esc(t.name)}">${isDone ? '✓' : ''}</button>
    <div class="t-main" data-act="editTask" data-id="${t.id}">
      <div class="t-name">${esc(t.name)}</div>
      <div class="t-meta">
        ${opts.showRoom && room ? `<span class="pill">${esc(room.icon)} ${esc(room.name)}</span>` : ''}
        <span class="pill">${pin}${who === 'shared' ? 'Shared' : esc(nameOf(who))}</span>
        <span class="pill quiet">${cadenceLabel(t.intervalDays)}</span>${due}
      </div>
    </div>
    <button class="icon-btn" data-act="snooze" data-id="${t.id}" aria-label="Snooze ${esc(t.name)}">💤</button>
  </div>`;
}

function evStats(ev) {
  const items = eventItems(ev), done = items.filter(i => i.done).length;
  return { items, done, total: items.length, left: items.length - done, pct: items.length ? Math.round(done / items.length * 100) : 0 };
}
function evCard(ev) {
  const T = todayStr(), cd = countdown(ev.date, T), s = evStats(ev);
  const past = cd.delta < 0;
  return `<button class="ev-card" data-act="openEvent" data-id="${ev.id}">
    <div class="ev-top"><span class="ic">${esc(ev.emoji || '🎉')}</span>
      <div><div class="ev-name">${esc(ev.name)}</div><div class="ev-sub">${esc(fmtLong(ev.date))}</div></div></div>
    <div class="bar"><i style="width:${s.pct}%"></i></div>
    <div class="t-meta"><span class="pill ${past && s.left ? 'over' : 'brass'}">${esc(cd.label)}</span>
      <span class="pill">${!s.total ? 'No tasks yet' : s.left ? `${s.left} left` : 'All done'}</span></div>
  </button>`;
}

function renderToday() {
  const T = todayStr(), uid = me();
  const all = S.tasks.map(t => ({ t, st: statusOf(t, T), who: whoOf(t) }));
  const vis = S.mineOnly ? all.filter(i => i.who === uid || i.who === 'shared') : all;
  const pick = s => vis.filter(i => i.st.state === s);
  const overdue = pick('overdue').sort((a, b) => a.st.delta - b.st.delta);
  const due = pick('due'), done = pick('done');
  const soon = pick('upcoming').filter(i => i.st.delta <= 7).sort((a, b) => a.st.delta - b.st.delta);
  const left = overdue.length + due.length;

  const h = new Date().getHours();
  const greet = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const first = (S.user.displayName || '').split(' ')[0];
  const now = new Date();
  const pips = [...done.map(() => 'done'), ...due.map(() => 'left'), ...overdue.map(() => 'over')]
    .map(c => `<span class="pip ${c}"></span>`).join('');
  const line = !vis.length ? 'Nothing to show yet.' : left === 0 ? (done.length ? 'Everything is done for today.' : 'Nothing is due today.') : `${left} left today`;

  const stats = members().map(u => {
    const wk = weekCount(S.history, u, T), st = streakFor(S.history, u, T);
    return `<span class="pill fern">${esc(nameOf(u))}: ${wk} this week</span>${st >= 2 ? `<span class="pill brass">🔥 ${st}-day streak</span>` : ''}`;
  }).join('');

  const invite = members().length < 2
    ? `<div class="banner"><div><b>Invite your partner</b><small>Share this code so they can join</small></div>
       <button class="btn" data-act="copyCode"><span class="code-sm">${esc(S.home.inviteCode)}</span> Copy</button></div>` : '';

  const evs = S.events.filter(e => e.date >= T && diffDays(T, e.date) <= 60)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6);
  const evBlock = evs.length ? `<section class="section"><div class="section-h"><h3>Coming up</h3>
    <button class="btn sm ghost" data-act="tab" data-v="events">All events</button></div>
    <div class="ev-strip">${evs.map(evCard).join('')}</div></section>` : '';

  const sec = (title, list) => list.length
    ? `<section class="section"><div class="section-h"><h3>${title}</h3><small>${list.length}</small></div>${list.map(i => taskCard(i.t, { showRoom: true })).join('')}</section>` : '';

  const adminDue = S.todos.filter(t => !t.done).map(t => ({ t, st: todoStatus(t, T) }))
    .filter(i => ['overdue', 'due'].includes(i.st.state) || (i.st.state === 'upcoming' && i.st.delta <= 7))
    .filter(i => !S.mineOnly || !i.t.assign || i.t.assign === 'any' || i.t.assign === uid)
    .sort((a, b) => a.t.due.localeCompare(b.t.due));
  const adminBlock = adminDue.length ? `<section class="section"><div class="section-h"><h3>Admin</h3>
    <button class="btn sm ghost" data-act="tab" data-v="admin">All admin</button></div>${adminDue.map(i => todoRow(i.t)).join('')}</section>` : '';

  return `<div class="hero">
      <div class="hero-greet">${greet}${first ? `, ${esc(first)}` : ''}</div>
      <div class="hero-day">${now.toLocaleDateString(undefined, { weekday: 'long' })}</div>
      <div class="hero-date">${now.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}</div>
      ${pips ? `<div class="pips" aria-hidden="true">${pips}</div>` : '<div style="height:14px"></div>'}
      <div class="hero-line">${line}</div>
      <div class="stats">${stats}</div>
    </div>
    ${invite}${evBlock}
    ${!S.tasks.length ? '<div class="empty"><b>No tasks yet</b>Open Rooms to add your first one.</div>' : ''}
    ${sec('Overdue', overdue)}${sec('Due today', due)}${sec('Done today', done)}${sec('This week', soon)}${adminBlock}`;
}

function renderRooms() {
  const r = S.roomId && roomById(S.roomId);
  if (r) return renderRoom(r);
  const T = todayStr();
  const cards = rooms().map(room => {
    const need = S.tasks.filter(t => t.roomId === room.id && ['overdue', 'due'].includes(statusOf(t, T).state)).length;
    const owner = roomOwner(room, members(), T);
    return `<button class="room-card" data-act="openRoom" data-id="${room.id}">
      <span class="ic">${esc(room.icon)}</span><div class="rc-name">${esc(room.name)}</div>
      <div class="t-meta"><span class="pill">${esc(nameOf(owner))} this week</span>
        ${need ? `<span class="pill brass">${need} to do</span>` : '<span class="pill quiet">All clear</span>'}</div></button>`;
  }).join('');
  return `<div class="page-h"><h2>Rooms</h2></div>
    <div class="room-grid">${cards}<button class="room-card add" data-act="addRoom">+ Add a room</button></div>`;
}

function renderRoom(r) {
  const T = todayStr(), owner = roomOwner(r, members(), T);
  const order = { overdue: 0, due: 1, upcoming: 2, done: 3, snoozed: 4 };
  const list = S.tasks.filter(t => t.roomId === r.id).map(t => ({ t, st: statusOf(t, T) }))
    .sort((a, b) => order[a.st.state] - order[b.st.state] || a.st.delta - b.st.delta);
  return `<div class="page-h"><button class="back" data-act="back">‹ Rooms</button></div>
    <div class="page-h"><h2>${esc(r.icon)} ${esc(r.name)}</h2>
      <button class="icon-btn" data-act="editRoom" data-id="${r.id}" aria-label="Edit room">✏️</button></div>
    <div class="owner-banner"><div><small>This week</small><b>${owner === me() ? 'Your turn' : `${esc(nameOf(owner))}’s turn`}</b></div>
      ${members().length > 1 ? `<button class="btn" data-act="swap" data-id="${r.id}">Swap this week</button>` : ''}</div>
    <section class="section">
      ${list.length ? list.map(i => taskCard(i.t, { dim: S.mineOnly })).join('') : '<div class="empty"><b>No tasks here</b>Add the first one below.</div>'}
      <button class="btn block" data-act="addTask" style="margin-top:6px">+ Add a task</button>
    </section>`;
}

function todoRow(td, opts = {}) {
  const T = todayStr(), st = todoStatus(td, T), uid = me();
  const any = !td.assign || td.assign === 'any', mine = td.assign === uid;
  const cls = ['task', mine ? 'mine' : any ? 'shared' : 'theirs'];
  if (st.state === 'done') cls.push('done');
  if (opts.dim && !mine && !any) cls.push('dim');
  let due = '';
  if (st.state === 'overdue') due = `<span class="pill over">${-st.delta}d overdue</span>`;
  else if (st.state === 'due') due = '<span class="pill brass">Due today</span>';
  else if (st.state === 'upcoming') due = `<span class="pill quiet">${st.delta === 1 ? 'Tomorrow' : esc(fmtShort(td.due))}</span>`;
  else if (st.state === 'done' && td.doneBy) due = `<span class="pill quiet">done by ${esc(nameOf(td.doneBy))}</span>`;
  const isDone = st.state === 'done';
  return `<div class="${cls.join(' ')}">
    <button class="check" data-act="toggleTodo" data-id="${td.id}" aria-label="${isDone ? 'Undo' : 'Mark done'}: ${esc(td.text)}">${isDone ? '✓' : ''}</button>
    <div class="t-main" data-act="editTodo" data-id="${td.id}">
      <div class="t-name">${esc(td.text)}</div>
      <div class="t-meta"><span class="pill">${any ? 'Anyone' : esc(nameOf(td.assign))}</span>${due}</div>
      ${td.note ? `<div class="ev-sub" style="margin-top:4px">${esc(td.note)}</div>` : ''}
    </div></div>`;
}

function renderAdmin() {
  const T = todayStr();
  const open = S.todos.filter(t => !t.done).map(t => ({ t, st: todoStatus(t, T) }));
  const by = s => open.filter(i => i.st.state === s).sort((a, b) => (a.t.due || '').localeCompare(b.t.due || '') || a.t.text.localeCompare(b.t.text));
  const overdue = by('overdue'), dated = [...by('due'), ...by('upcoming')], undated = by('nodate');
  const done = S.todos.filter(t => t.done && t.doneOn && diffDays(t.doneOn, T) <= 30)
    .sort((a, b) => b.doneOn.localeCompare(a.doneOn)).slice(0, 10);
  const sec = (title, list, extra = '') => list.length
    ? `<section class="section"><div class="section-h"><h3>${title}</h3>${extra || `<small>${list.length}</small>`}</div>${list.map(i => todoRow(i.t || i, { dim: S.mineOnly })).join('')}</section>` : '';
  return `<div class="page-h"><h2>Admin</h2><button class="btn primary" data-act="addTodo">+ New task</button></div>
    ${!S.todos.some(t => !t.done) ? '<div class="empty"><b>Nothing to sort out</b>Add one-off jobs like renewing insurance or booking the plumber. Each is done once and then gone.</div>' : ''}
    ${sec('Overdue', overdue)}${sec('Coming up', dated)}${sec('Whenever', undated)}
    ${done.length ? `<section class="section"><div class="section-h"><h3>Done</h3><button class="btn sm ghost" data-act="clearDone">Clear done</button></div>${done.map(t => todoRow(t, { dim: false })).join('')}</section>` : ''}`;
}

function groceryRow(g) {
  return `<div class="task shared ${g.inCart ? 'done' : ''}">
    <button class="check" data-act="toggleGrocery" data-id="${g.id}" aria-label="${g.inCart ? 'Put back on the list' : 'Put in cart'}: ${esc(g.name)}">${g.inCart ? '✓' : ''}</button>
    <div class="t-main" data-act="editGrocery" data-id="${g.id}">
      <div class="t-name">${esc(g.name)}</div>
      ${(g.qty || 1) > 1 ? `<div class="t-meta"><span class="pill brass">× ${g.qty}</span></div>` : ''}
    </div></div>`;
}

function renderGroceries() {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const open = S.groceries.filter(g => !g.inCart), cart = S.groceries.filter(g => g.inCart).sort(byName);
  const aisles = AISLES.map(a => ({ a, items: open.filter(g => (g.aisle || 'other') === a.id).sort(byName) })).filter(x => x.items.length);
  const openKeys = new Set(open.map(g => g.key));
  const usual = S.staples.filter(x => (x.count || 0) >= 2 && !openKeys.has(x.id)).sort((a, b) => b.count - a.count).slice(0, 8);
  return `<div class="page-h"><h2>Groceries</h2><span class="ev-sub">${open.length ? `${open.length} to get` : ''}</span></div>
    <form class="quickadd" data-form="grocery">
      <label style="flex:1">Add items<textarea id="gi" name="text" rows="1" autocomplete="off" placeholder="Milk, 2 apples, or paste a list"></textarea></label>
      <button class="btn primary">Add</button>
    </form>
    <div id="gsug" class="chips"></div>
    ${usual.length ? `<div class="ev-sub" style="margin-top:10px">Your usual items</div><div class="chips">${usual.map(x => `<button class="chip" data-act="addStaple" data-key="${esc(x.id)}">+ ${esc(x.name)}</button>`).join('')}</div>` : ''}
    ${!S.groceries.length ? '<div class="empty"><b>The list is empty</b>Add what you need above. Items you buy often show up as one-tap shortcuts.</div>' : ''}
    ${aisles.map(({ a, items }) => `<div class="aisle-h"><span aria-hidden="true">${a.icon}</span><h3>${a.name}</h3><small>${items.length}</small></div>${items.map(groceryRow).join('')}`).join('')}
    ${cart.length ? `<div class="aisle-h"><span aria-hidden="true">🛒</span><h3>In cart</h3><button class="btn sm ghost" data-act="clearCart">Clear cart</button></div>${cart.map(groceryRow).join('')}` : ''}`;
}

function updateSuggest() {
  const box = $('#gsug'), inp = $('#gi'); if (!box || !inp) return;
  const q = inp.value.split('\n').pop().split(',').pop().trim().toLowerCase();
  if (q.length < 2) { box.innerHTML = ''; return; }
  const openKeys = new Set(S.groceries.filter(g => !g.inCart).map(g => g.key));
  box.innerHTML = S.staples.filter(x => x.name && x.name.toLowerCase().includes(q) && !openKeys.has(x.id))
    .sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 5)
    .map(x => `<button type="button" class="chip" data-act="addStaple" data-key="${esc(x.id)}">+ ${esc(x.name)}</button>`).join('');
}

function renderEvents() {
  const ev = S.eventId && S.events.find(e => e.id === S.eventId);
  if (ev) return renderEvent(ev);
  const T = todayStr();
  const up = S.events.filter(e => e.date >= T).sort((a, b) => a.date.localeCompare(b.date));
  const past = S.events.filter(e => e.date < T).sort((a, b) => b.date.localeCompare(a.date));
  return `<div class="page-h"><h2>Events</h2><button class="btn primary" data-act="newEvent">+ New event</button></div>
    ${!S.events.length ? '<div class="empty"><b>Plan ahead</b>Make a checklist for a party, a visit, or a deadline.</div>' : ''}
    ${up.length ? `<section class="section ev-list">${up.map(evCard).join('')}</section>` : ''}
    ${past.length ? `<section class="section ev-list"><div class="section-h"><h3>Past</h3></div>${past.map(evCard).join('')}</section>` : ''}`;
}

function renderEvent(ev) {
  const T = todayStr(), cd = countdown(ev.date, T), s = evStats(ev), uid = me();
  const row = i => {
    const other = i.assign && i.assign !== 'any' && i.assign !== uid;
    return `<div class="task ${i.done ? 'done' : ''} ${S.mineOnly && other ? 'dim' : ''} ${i.assign === uid ? 'mine' : other ? 'theirs' : 'shared'}">
      <button class="check" data-act="toggleItem" data-ev="${ev.id}" data-id="${i.id}" aria-label="${i.done ? 'Undo' : 'Mark done'}: ${esc(i.text)}">${i.done ? '✓' : ''}</button>
      <div class="t-main" data-act="editItem" data-ev="${ev.id}" data-id="${i.id}">
        <div class="t-name">${esc(i.text)}</div>
        <div class="t-meta">${i.assign && i.assign !== 'any' ? `<span class="pill">${esc(nameOf(i.assign))}</span>` : ''}
          ${i.done && i.by ? `<span class="pill quiet">done by ${esc(nameOf(i.by))}</span>` : ''}</div>
      </div></div>`;
  };
  const todo = s.items.filter(i => !i.done), fin = s.items.filter(i => i.done);
  return `<div class="page-h"><button class="back" data-act="back">‹ Events</button></div>
    <div class="ev-hero">
      <div class="ev-top"><span class="ic" style="font-size:2rem">${esc(ev.emoji || '🎉')}</span>
        <div style="flex:1;min-width:0"><h2 style="font-size:1.6rem;overflow-wrap:anywhere">${esc(ev.name)}</h2>
        <div class="ev-sub">${esc(fmtLong(ev.date))}</div></div>
        <button class="icon-btn" data-act="editEvent" data-id="${ev.id}" aria-label="Edit event">✏️</button></div>
      <div class="big" style="margin:12px 0 8px">${esc(cd.label)}</div>
      <div class="bar"><i style="width:${s.pct}%"></i></div>
      <div class="ev-sub" style="margin-top:6px">${s.total ? `${s.done} of ${s.total} done` : 'Nothing on the list yet'}</div>
    </div>
    <form class="quickadd" data-form="items" data-id="${ev.id}">
      <label style="flex:1">Add tasks<textarea id="qa" name="text" rows="1" placeholder="Type one, or paste a list"></textarea></label>
      <button class="btn primary">Add</button>
    </form>
    ${todo.map(row).join('')}
    ${fin.length ? `<div class="section-h" style="margin-top:18px"><h3>Done</h3><small>${fin.length}</small></div>${fin.map(row).join('')}` : ''}`;
}

// ── Modals ───────────────────────────────────────────────────────────────────
function openModal(html) {
  $('#modal').innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  $('#modal').classList.add('open');
  const f = $('#modal input:not([type=date]), #modal textarea'); if (f) f.focus();
}
function closeModal() { $('#modal').classList.remove('open'); $('#modal').innerHTML = ''; }

function assignOptions(selected, { any = false, task = false } = {}) {
  const opts = [];
  if (task) opts.push(['room', 'Follows the room (swaps weekly)'], ['alternate', 'Takes turns each time']);
  if (any) opts.push(['any', 'Anyone']);
  members().forEach(u => opts.push([u, task ? (u === me() ? 'Always me' : `Always ${nameOf(u)}`) : nameOf(u)]));
  if (task) opts.push(['shared', 'Shared']);
  return opts.map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');
}

function openTaskModal({ id, roomId }) {
  const t = id ? S.tasks.find(x => x.id === id) : null;
  const rm = t?.roomId || roomId || rooms()[0]?.id;
  if (!rm) return toast('Add a room first.');
  const iv = t?.intervalDays ?? 7;
  const preset = [1, 7, 14, 30].includes(iv) ? String(iv) : 'custom';
  const reps = [['1', 'Every day'], ['7', 'Every week'], ['14', 'Every 2 weeks'], ['30', 'Every month'], ['custom', 'Custom number of days']];
  openModal(`<h3>${t ? 'Edit task' : 'New task'}</h3>
    <form data-form="task" data-id="${t?.id || ''}">
      <label>Task<input name="name" required maxlength="80" value="${esc(t?.name || '')}" autocomplete="off"></label>
      <label>Room<select name="roomId">${rooms().map(r => `<option value="${esc(r.id)}" ${r.id === rm ? 'selected' : ''}>${esc(r.icon)} ${esc(r.name)}</option>`).join('')}</select></label>
      <label>Repeats<select name="repeat" id="repeatSel">${reps.map(([v, l]) => `<option value="${v}" ${v === preset ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label id="customWrap" class="${preset === 'custom' ? '' : 'hidden'}">How many days between each time?<input type="number" name="custom" min="1" max="365" value="${preset === 'custom' ? iv : ''}"></label>
      <label>Who does it<select name="assign">${assignOptions(t?.assign || 'room', { task: true })}</select></label>
      ${t ? '' : `<label>First due<input type="date" name="firstDue" value="${todayStr()}"></label>`}
      <div class="actions">
        ${t ? `<button type="button" class="btn danger" data-act="deleteTask" data-id="${t.id}">Delete</button>` : ''}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save task</button>
      </div></form>`);
}

function openRoomModal(id) {
  const r = id ? roomById(id) : null;
  openModal(`<h3>${r ? 'Edit room' : 'New room'}</h3>
    <form data-form="room" data-id="${r?.id || ''}">
      <div class="row"><label style="width:84px">Icon<input name="icon" maxlength="4" value="${esc(r?.icon || '🏠')}"></label>
      <label style="flex:1;min-width:150px">Name<input name="name" required maxlength="40" value="${esc(r?.name || '')}" autocomplete="off"></label></div>
      <div class="actions">
        ${r ? `<button type="button" class="btn danger" data-act="deleteRoom" data-id="${r.id}">Delete room</button>` : ''}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save room</button>
      </div></form>`);
}

function openEventModal(id) {
  const ev = id ? S.events.find(e => e.id === id) : null;
  openModal(`<h3>${ev ? 'Edit event' : 'New event'}</h3>
    <form data-form="event" data-id="${ev?.id || ''}">
      <div class="row"><label style="width:84px">Icon<input name="emoji" maxlength="4" value="${esc(ev?.emoji || '🎉')}"></label>
      <label style="flex:1;min-width:150px">Name<input name="name" required maxlength="60" value="${esc(ev?.name || '')}" placeholder="Housewarming party" autocomplete="off"></label></div>
      <label>Date<input type="date" name="date" required value="${esc(ev?.date || addDays(todayStr(), 7))}"></label>
      ${ev ? '' : '<label>Tasks to finish first<textarea name="list" rows="5" placeholder="One per line, for example:&#10;Clean the oven&#10;Mop the floors&#10;Buy ice"></textarea></label>'}
      <div class="actions">
        ${ev ? `<button type="button" class="btn danger" data-act="deleteEvent" data-id="${ev.id}">Delete</button>` : ''}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save event</button>
      </div></form>`);
}

function openItemModal(evId, itemId) {
  const ev = S.events.find(e => e.id === evId), it = ev?.items?.[itemId];
  if (!it) return;
  openModal(`<h3>Edit task</h3>
    <form data-form="item" data-ev="${evId}" data-id="${itemId}">
      <label>Task<input name="text" required maxlength="120" value="${esc(it.text)}" autocomplete="off"></label>
      <label>Who does it<select name="assign">${assignOptions(it.assign || 'any', { any: true })}</select></label>
      <div class="actions">
        <button type="button" class="btn danger" data-act="deleteItem" data-ev="${evId}" data-id="${itemId}">Delete</button>
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save task</button>
      </div></form>`);
}

function openTodoModal(id) {
  const td = id ? S.todos.find(x => x.id === id) : null;
  openModal(`<h3>${td ? 'Edit admin task' : 'New admin task'}</h3>
    <form data-form="todo" data-id="${td?.id || ''}">
      <label>Task<input name="text" required maxlength="100" value="${esc(td?.text || '')}" placeholder="Renew car insurance" autocomplete="off"></label>
      <label>Who does it<select name="assign">${assignOptions(td?.assign || 'any', { any: true })}</select></label>
      <label>Due date (optional)<input type="date" name="due" value="${esc(td?.due || '')}"></label>
      <label>Note (optional)<input name="note" maxlength="140" value="${esc(td?.note || '')}" autocomplete="off"></label>
      <div class="actions">
        ${td ? `<button type="button" class="btn danger" data-act="deleteTodo" data-id="${td.id}">Delete</button>` : ''}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save task</button>
      </div></form>`);
}

function openGroceryModal(id) {
  const g = S.groceries.find(x => x.id === id); if (!g) return;
  openModal(`<h3>Edit item</h3>
    <form data-form="groceryEdit" data-id="${g.id}">
      <label>Item<input name="name" required maxlength="60" value="${esc(g.name)}" autocomplete="off"></label>
      <div class="row"><label style="width:96px">Quantity<input type="number" name="qty" min="1" max="99" value="${g.qty || 1}"></label>
      <label style="flex:1;min-width:150px">Aisle<select name="aisle">${AISLES.map(a => `<option value="${a.id}" ${a.id === (g.aisle || 'other') ? 'selected' : ''}>${a.icon} ${a.name}</option>`).join('')}</select></label></div>
      <div class="actions">
        <button type="button" class="btn danger" data-act="deleteGrocery" data-id="${g.id}">Delete</button>
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save item</button>
      </div></form>`);
}

function openSnooze(id) {
  const t = S.tasks.find(x => x.id === id); if (!t) return;
  const T = todayStr();
  openModal(`<h3>Snooze “${esc(t.name)}”</h3>
    <div class="row">
      <button class="btn" data-act="snoozeTo" data-id="${id}" data-days="1">Tomorrow</button>
      <button class="btn" data-act="snoozeTo" data-id="${id}" data-days="3">3 days</button>
      <button class="btn" data-act="snoozeTo" data-id="${id}" data-days="7">1 week</button>
    </div>
    <form data-form="snooze" data-id="${id}"><label>Or pick a date<input type="date" name="date" min="${addDays(T, 1)}" required></label>
      <div class="actions">
        ${t.snoozedUntil && t.snoozedUntil > T ? `<button type="button" class="btn danger" data-act="snoozeTo" data-id="${id}" data-days="0">Wake it up now</button>` : ''}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Snooze</button>
      </div></form>`);
}

function notifOn() {
  return localStorage.getItem('fl_notify') === '1' && 'Notification' in window && Notification.permission === 'granted';
}
function openSettings() {
  const T = todayStr();
  const rows = members().map(u => {
    const st = streakFor(S.history, u, T), wk = weekCount(S.history, u, T);
    return `<div class="member">${avatar(u)}<div><b>${esc(nameOf(u))}</b>
      <small>${wk} done this week${st >= 2 ? `, ${st}-day streak` : ''}</small></div></div>`;
  }).join('');
  openModal(`<h3>${esc(S.home.name)}</h3>${rows}
    ${members().length < 2 ? `<div class="invite"><div><small>Invite code for your partner</small><div class="code">${esc(S.home.inviteCode)}</div></div><button class="btn" data-act="copyCode">Copy</button></div>` : ''}
    <button class="btn block" data-act="notif">${notifOn() ? 'Daily reminder is on. Tap to turn off' : 'Turn on a daily reminder'}</button>
    <p class="hint">The reminder appears when you open the app after 8am and something is due. Fully automatic push would need a paid server.</p>
    <div class="row"><button class="btn ghost" data-act="signout">Sign out</button>
      <button class="btn primary" data-act="close" style="margin-left:auto">Done</button></div>`);
}

// ── Data actions ─────────────────────────────────────────────────────────────
async function toggleTask(id) {
  const t = S.tasks.find(x => x.id === id); if (!t) return;
  const T = todayStr(), ref = doc(col('tasks'), id), hRef = doc(col('history'), `${id}_${T}`);
  const b = writeBatch(db);
  if (t.lastDone === T) { // undo today's completion
    const patch = { lastDone: t.prevDone ?? null, prevDone: deleteField(), prevTurn: deleteField() };
    if (t.assign === 'alternate') patch.turn = t.prevTurn || deleteField();
    b.update(ref, patch); b.delete(hRef);
  } else {
    const patch = { lastDone: T, prevDone: t.lastDone || null, prevTurn: t.turn || null, snoozedUntil: deleteField() };
    if (t.assign === 'alternate') patch.turn = members().find(u => u !== me()) || me();
    b.update(ref, patch);
    b.set(hRef, { taskId: id, name: t.name, roomId: t.roomId, uid: me(), date: T, at: serverTimestamp() });
  }
  await b.commit();
}

async function snoozeTo(id, days) {
  await updateDoc(doc(col('tasks'), id), { snoozedUntil: days ? addDays(todayStr(), days) : deleteField() });
  closeModal(); toast(days ? 'Snoozed.' : 'Back on the list.');
}

async function swapRoom(id) {
  const m = members(); if (m.length < 2) return toast('Invite your partner first.');
  const T = todayStr(), wk = mondayOf(T);
  const next = rooms().map(r => {
    if (r.id !== id) return r;
    const cur = roomOwner(r, m, T);
    return { ...r, overrides: { [wk]: m.find(u => u !== cur) } };
  });
  await updateDoc(homeRef(), { rooms: next });
  toast('Swapped for this week.');
}
async function deleteRoom(id) {
  if (!confirm('Delete this room and all of its tasks?')) return;
  const b = writeBatch(db);
  S.tasks.filter(t => t.roomId === id).forEach(t => b.delete(doc(col('tasks'), t.id)));
  b.update(homeRef(), { rooms: rooms().filter(r => r.id !== id) });
  await b.commit();
  S.roomId = null; closeModal(); toast('Room deleted.');
}

// ── Forms ────────────────────────────────────────────────────────────────────
const FORMS = {
  async create(fd) {
    const name = String(fd.get('name')).trim(); if (!name) return;
    const homeId = rid(20), uid = me(), code = await freshCode(), T = todayStr();
    const seedRooms = DEFAULT_ROOMS.map((r, i) => ({ ...r, offset: i % 2 }));
    await setDoc(doc(db, 'homes', homeId), {
      name, members: [uid], profiles: { [uid]: profile() }, rooms: seedRooms,
      inviteCode: code, createdAt: serverTimestamp()
    });
    await setDoc(doc(db, 'invites', code), { homeId });
    await setDoc(doc(db, 'userHomes', uid), { homeId });
    const b = writeBatch(db);
    DEFAULT_TASKS.forEach(([roomId, tname, interval], i) => b.set(doc(db, 'homes', homeId, 'tasks', rid()), {
      name: tname, roomId, intervalDays: interval, assign: 'room', lastDone: null,
      firstDue: interval === 1 ? T : addDays(T, i % Math.min(interval, 7)), createdAt: serverTimestamp()
    }));
    await b.commit();
    startHome(homeId);
  },
  async join(fd) {
    const code = String(fd.get('code')).trim().toUpperCase();
    const inv = await getDoc(doc(db, 'invites', code));
    if (!inv.exists()) return toast('That code was not found. Check it and try again.');
    const homeId = inv.data().homeId;
    try {
      await updateDoc(doc(db, 'homes', homeId), { members: arrayUnion(me()), [`profiles.${me()}`]: profile() });
    } catch (e) { console.error(e); return toast('Could not join. This household may already have two members.'); }
    await setDoc(doc(db, 'userHomes', me()), { homeId });
    startHome(homeId);
  },
  async task(fd, form) {
    const id = form.dataset.id, rp = fd.get('repeat');
    const interval = rp === 'custom' ? Math.min(365, Math.max(1, parseInt(fd.get('custom'), 10) || 7)) : +rp;
    const data = { name: String(fd.get('name')).trim(), roomId: fd.get('roomId'), intervalDays: interval, assign: fd.get('assign') };
    if (!data.name) return;
    if (id) {
      const old = S.tasks.find(t => t.id === id);
      if (data.assign === 'alternate' && !old?.turn) data.turn = me();
      await updateDoc(doc(col('tasks'), id), data);
    } else {
      await setDoc(doc(col('tasks'), rid()), {
        ...data, lastDone: null, firstDue: fd.get('firstDue') || todayStr(),
        ...(data.assign === 'alternate' ? { turn: me() } : {}), createdAt: serverTimestamp()
      });
    }
    closeModal(); toast('Task saved.');
  },
  async room(fd, form) {
    const id = form.dataset.id, name = String(fd.get('name')).trim(), icon = String(fd.get('icon')).trim() || '🏠';
    if (!name) return;
    const next = id ? rooms().map(r => r.id === id ? { ...r, name, icon } : r)
      : [...rooms(), { id: rid(8), name, icon, offset: rooms().length % 2 }];
    await updateDoc(homeRef(), { rooms: next });
    closeModal(); toast('Room saved.');
  },
  async event(fd, form) {
    const id = form.dataset.id, name = String(fd.get('name')).trim();
    const emoji = String(fd.get('emoji')).trim() || '🎉', date = fd.get('date');
    if (!name || !date) return;
    if (id) { await updateDoc(doc(col('events'), id), { name, emoji, date }); }
    else {
      const items = {}; const base = Date.now();
      parseLines(fd.get('list')).forEach((text, i) => { items[rid(8)] = { text, done: false, assign: 'any', order: base + i }; });
      const newId = rid();
      await setDoc(doc(col('events'), newId), { name, emoji, date, items, createdAt: serverTimestamp() });
      S.view = 'events'; S.eventId = newId;
    }
    closeModal(); toast('Event saved.');
  },
  async item(fd, form) {
    const text = String(fd.get('text')).trim(); if (!text) return;
    const p = `items.${form.dataset.id}`;
    await updateDoc(doc(col('events'), form.dataset.ev), { [`${p}.text`]: text, [`${p}.assign`]: fd.get('assign') });
    closeModal();
  },
  async items(fd, form) {
    const lines = parseLines(fd.get('text')); if (!lines.length) return;
    const upd = {}; const base = Date.now();
    lines.forEach((text, i) => { upd[`items.${rid(8)}`] = { text, done: false, assign: 'any', order: base + i }; });
    form.reset();
    await updateDoc(doc(col('events'), form.dataset.id), upd);
  },
  async todo(fd, form) {
    const id = form.dataset.id, text = String(fd.get('text')).trim(); if (!text) return;
    const data = { text, assign: fd.get('assign') || 'any', due: fd.get('due') || null, note: String(fd.get('note') || '').trim() };
    if (id) await updateDoc(doc(col('todos'), id), data);
    else await setDoc(doc(col('todos'), rid()), { ...data, done: false, createdAt: serverTimestamp() });
    closeModal(); toast('Task saved.');
  },
  async grocery(fd, form) {
    const entries = parseGroceryList(fd.get('text')); if (!entries.length) return;
    form.reset(); updateSuggest();
    await addGroceryItems(entries);
  },
  async groceryEdit(fd, form) {
    const name = String(fd.get('name')).trim(); if (!name) return;
    const aisle = fd.get('aisle'), key = groceryKey(name), qty = Math.min(99, Math.max(1, parseInt(fd.get('qty'), 10) || 1));
    const b = writeBatch(db);
    b.update(doc(col('groceries'), form.dataset.id), { name, key, qty, aisle });
    if (key) b.set(doc(col('staples'), key), { name, aisle }, { merge: true }); // teaches the aisle for next time
    await b.commit(); closeModal();
  },
  async snooze(fd, form) { await snoozeTo(form.dataset.id, diffDays(todayStr(), fd.get('date'))); }
};

// Adds items; same item typed twice merges into one row with a bigger quantity
async function addGroceryItems(entries) {
  if (!entries.length) return;
  const open = new Map(S.groceries.filter(g => !g.inCart && g.key).map(g => [g.key, { id: g.id, qty: g.qty || 1, existing: true }]));
  const staples = new Map(S.staples.map(x => [x.id, x]));
  const fresh = [];
  for (const e of entries) {
    const key = groceryKey(e.name), hit = key && open.get(key);
    if (hit) { hit.qty += e.qty; hit.dirty = true; continue; }
    const item = { id: rid(), name: e.name, key, qty: e.qty, aisle: e.aisle || staples.get(key)?.aisle || guessAisle(e.name) };
    fresh.push(item); if (key) open.set(key, { id: item.id, qty: item.qty, item });
  }
  const b = writeBatch(db);
  for (const h of open.values()) {
    if (h.existing && h.dirty) b.update(doc(col('groceries'), h.id), { qty: Math.min(99, h.qty) });
    if (h.item) h.item.qty = Math.min(99, h.qty);
  }
  fresh.forEach(it => b.set(doc(col('groceries'), it.id), {
    name: it.name, key: it.key, qty: it.qty, aisle: it.aisle, inCart: false, addedBy: me(), createdAt: serverTimestamp()
  }));
  await b.commit();
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
async function freshCode() {
  for (let i = 0; i < 6; i++) {
    const a = new Uint8Array(6); crypto.getRandomValues(a);
    const c = [...a].map(x => CODE_CHARS[x % CODE_CHARS.length]).join('');
    if (!(await getDoc(doc(db, 'invites', c))).exists()) return c;
  }
  throw new Error('Could not make an invite code. Try again.');
}

// ── Click and form wiring ────────────────────────────────────────────────────
const ACT = {
  tab: d => { S.view = d.v; S.roomId = null; S.eventId = null; render(); window.scrollTo(0, 0); },
  mine: () => { S.mineOnly = !S.mineOnly; localStorage.setItem('fl_mine', S.mineOnly ? '1' : '0'); render(); },
  toggle: d => toggleTask(d.id),
  snooze: d => openSnooze(d.id),
  snoozeTo: d => snoozeTo(d.id, +d.days),
  editTask: d => openTaskModal({ id: d.id }),
  addTask: () => openTaskModal({ roomId: S.roomId }),
  deleteTask: async d => {
    if (!confirm('Delete this task?')) return;
    await deleteDoc(doc(col('tasks'), d.id)); closeModal(); toast('Task deleted.');
  },
  openRoom: d => { S.roomId = d.id; render(); window.scrollTo(0, 0); },
  addRoom: () => openRoomModal(),
  editRoom: d => openRoomModal(d.id),
  deleteRoom: d => deleteRoom(d.id),
  swap: d => swapRoom(d.id),
  back: () => { if (S.view === 'events') S.eventId = null; else S.roomId = null; render(); },
  newEvent: () => openEventModal(),
  openEvent: d => { S.view = 'events'; S.eventId = d.id; render(); window.scrollTo(0, 0); },
  editEvent: d => openEventModal(d.id),
  deleteEvent: async d => {
    if (!confirm('Delete this event and its checklist?')) return;
    await deleteDoc(doc(col('events'), d.id)); S.eventId = null; closeModal(); toast('Event deleted.');
  },
  toggleItem: d => {
    const it = S.events.find(e => e.id === d.ev)?.items?.[d.id]; if (!it) return;
    const p = `items.${d.id}`;
    return updateDoc(doc(col('events'), d.ev), { [`${p}.done`]: !it.done, [`${p}.by`]: it.done ? deleteField() : me() });
  },
  editItem: d => openItemModal(d.ev, d.id),
  deleteItem: async d => {
    await updateDoc(doc(col('events'), d.ev), { [`items.${d.id}`]: deleteField() }); closeModal();
  },
  addTodo: () => openTodoModal(),
  editTodo: d => openTodoModal(d.id),
  toggleTodo: d => {
    const td = S.todos.find(x => x.id === d.id); if (!td) return;
    return updateDoc(doc(col('todos'), d.id), td.done
      ? { done: false, doneBy: deleteField(), doneOn: deleteField() }
      : { done: true, doneBy: me(), doneOn: todayStr() });
  },
  deleteTodo: async d => {
    if (!confirm('Delete this task?')) return;
    await deleteDoc(doc(col('todos'), d.id)); closeModal(); toast('Task deleted.');
  },
  clearDone: async () => {
    const done = S.todos.filter(t => t.done); if (!done.length) return;
    if (!confirm('Remove all completed admin tasks?')) return;
    const b = writeBatch(db); done.forEach(t => b.delete(doc(col('todos'), t.id))); await b.commit();
  },
  toggleGrocery: d => {
    const g = S.groceries.find(x => x.id === d.id); if (!g) return;
    return updateDoc(doc(col('groceries'), d.id), { inCart: !g.inCart });
  },
  editGrocery: d => openGroceryModal(d.id),
  deleteGrocery: async d => { await deleteDoc(doc(col('groceries'), d.id)); closeModal(); },
  addStaple: async d => {
    const x = S.staples.find(y => y.id === d.key); if (!x) return;
    const inp = $('#gi'); if (inp) { inp.value = ''; updateSuggest(); }
    await addGroceryItems([{ name: x.name, qty: 1, aisle: x.aisle }]);
  },
  clearCart: async () => {
    const cart = S.groceries.filter(g => g.inCart); if (!cart.length) return;
    const b = writeBatch(db), T = todayStr();
    cart.forEach(g => {
      b.delete(doc(col('groceries'), g.id));
      if (g.key) b.set(doc(col('staples'), g.key), { name: g.name, aisle: g.aisle || 'other', count: increment(1), last: T }, { merge: true });
    });
    await b.commit(); toast('Cart cleared.');
  },
  settings: () => openSettings(),
  copyCode: async () => {
    try { await navigator.clipboard.writeText(S.home.inviteCode); toast('Code copied.'); }
    catch (e) { toast(`Your code is ${S.home.inviteCode}`); }
  },
  notif: async () => {
    if (notifOn()) { localStorage.setItem('fl_notify', '0'); }
    else {
      if (!('Notification' in window)) return toast('Not available here. On iPhone, add Flourish to your Home Screen first.');
      const p = await Notification.requestPermission();
      if (p !== 'granted') return toast('Notifications are blocked in your browser settings.');
      localStorage.setItem('fl_notify', '1'); maybeNotify(true);
    }
    openSettings();
  },
  signout: async () => { stopHome(); closeModal(); await signOut(auth); },
  close: () => closeModal()
};

document.addEventListener('click', async e => {
  if (e.target.id === 'modal') return closeModal();
  const el = e.target.closest('[data-act]'); if (!el) return;
  try { await ACT[el.dataset.act]?.(el.dataset); }
  catch (err) { console.error(err); toast(err.code === 'permission-denied' ? 'Not allowed. Check your Firestore rules.' : (err.message || 'Something went wrong.')); }
});
document.addEventListener('submit', async e => {
  const form = e.target.closest('form[data-form]'); if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('button:not([type])'); if (btn) btn.disabled = true;
  try { await FORMS[form.dataset.form](new FormData(form), form); }
  catch (err) { console.error(err); toast(err.code === 'permission-denied' ? 'Not allowed. Check your Firestore rules.' : (err.message || 'Something went wrong.')); }
  finally { if (btn) btn.disabled = false; }
});
document.addEventListener('change', e => {
  if (e.target.id === 'repeatSel') $('#customWrap').classList.toggle('hidden', e.target.value !== 'custom');
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if ((e.target.id === 'qa' || e.target.id === 'gi') && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.form.requestSubmit(); }
});
document.addEventListener('input', e => { if (e.target.id === 'gi') updateSuggest(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); maybeNotify(); } });

// ── Reminders and app badge (free: runs when the app is opened) ──────────────
async function maybeNotify(force = false) {
  if (!S.user || !S.home) return;
  const T = todayStr(), uid = me();
  const mine = S.tasks.filter(t => {
    const s = statusOf(t, T).state, w = whoOf(t);
    return (s === 'overdue' || s === 'due') && (w === uid || w === 'shared');
  }).length + S.todos.filter(t => {
    const s = todoStatus(t, T).state;
    return (s === 'overdue' || s === 'due') && (!t.assign || t.assign === 'any' || t.assign === uid);
  }).length;
  try { if (navigator.setAppBadge) { mine ? await navigator.setAppBadge(mine) : await navigator.clearAppBadge(); } } catch (e) { /* unsupported */ }
  if (!notifOn() || !mine) return;
  if (!force && (localStorage.getItem('fl_notified') === T || new Date().getHours() < 8)) return;
  localStorage.setItem('fl_notified', T);
  const reg = await navigator.serviceWorker?.ready;
  reg?.showNotification('Flourish', { body: `${mine} task${mine === 1 ? '' : 's'} to do today`, icon: 'icon-192.png', badge: 'icon-192.png' });
}

// ── Household lifecycle ──────────────────────────────────────────────────────
function stopHome() {
  S.unsubs.forEach(u => u()); S.unsubs = [];
  Object.assign(S, { homeId: null, home: null, tasks: [], events: [], todos: [], groceries: [], staples: [], history: [], roomId: null, eventId: null, view: 'today', profileSynced: false });
}
function startHome(homeId) {
  stopHome(); S.homeId = homeId;
  const base = doc(db, 'homes', homeId);
  const since = addDays(todayStr(), -90);
  const err = e => { console.error(e); toast(`Sync problem: ${e.code || e.message}`); };
  S.unsubs = [
    onSnapshot(base, snap => {
      if (!snap.exists()) { stopHome(); show('setup'); return; }
      S.home = snap.data();
      if (!S.profileSynced) {
        S.profileSynced = true;
        const p = S.home.profiles?.[me()];
        if (!p || p.name !== profile().name || p.photo !== profile().photo) {
          updateDoc(base, { [`profiles.${me()}`]: profile() }).catch(() => {});
        }
      }
      show('app'); render();
    }, err),
    onSnapshot(collection(base, 'tasks'), s => { S.tasks = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); maybeNotify(); }, err),
    onSnapshot(collection(base, 'todos'), s => { S.todos = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); maybeNotify(); }, err),
    onSnapshot(collection(base, 'groceries'), s => { S.groceries = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, err),
    onSnapshot(collection(base, 'staples'), s => { S.staples = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, err),
    onSnapshot(collection(base, 'events'), s => { S.events = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, err),
    onSnapshot(query(collection(base, 'history'), where('date', '>=', since)), s => { S.history = s.docs.map(d => d.data()); render(); }, err)
  ];
}

// ── Auth ─────────────────────────────────────────────────────────────────────
$('#googleBtn').addEventListener('click', async () => {
  const provider = new GoogleAuthProvider();
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) {
      try { await signInWithRedirect(auth, provider); } catch (e2) { toast(e2.message); }
    } else if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) {
      toast(e.code === 'auth/unauthorized-domain'
        ? 'This web address is not authorized in Firebase Authentication settings.' : e.message);
    }
  }
});

onAuthStateChanged(auth, async user => {
  S.user = user;
  if (!user) { stopHome(); show('auth'); return; }
  try {
    const snap = await getDoc(doc(db, 'userHomes', user.uid));
    if (snap.exists()) startHome(snap.data().homeId); else show('setup');
  } catch (e) { console.error(e); toast('Could not load your household. Check your connection.'); show('setup'); }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
