// logic.js — pure scheduling helpers (no Firebase, no DOM)

const pad = n => String(n).padStart(2, '0');

// All dates are local-calendar strings "YYYY-MM-DD" (never UTC, so evenings don't roll over early)
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const todayStr = () => ymd(new Date());
export const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
export const diffDays = (a, b) => {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 864e5);
};
export const mondayOf = s => {
  const d = parseD(s); const day = d.getDay();
  d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
  return ymd(d);
};
// 2020-01-06 was a Monday; week index only matters for parity-based rotation
export const weekIndex = s => Math.floor(diffDays('2020-01-06', mondayOf(s)) / 7);

// ── Tasks ────────────────────────────────────────────────────────────────────
// state: done (completed today) | snoozed | overdue | due | upcoming
export function statusOf(t, T) {
  const interval = Math.max(1, t.intervalDays || 7);
  const next = t.lastDone ? addDays(t.lastDone, interval) : (t.firstDue || T);
  const delta = diffDays(T, next);
  if (t.lastDone === T) return { state: 'done', delta, next };
  if (t.snoozedUntil && t.snoozedUntil > T) return { state: 'snoozed', delta: diffDays(T, t.snoozedUntil), next };
  // A missed daily task is simply due again today, not "overdue"
  if (delta < 0) return { state: interval === 1 ? 'due' : 'overdue', delta, next };
  if (delta === 0) return { state: 'due', delta, next };
  return { state: 'upcoming', delta, next };
}

export function cadenceLabel(n) {
  if (n === 1) return 'Daily';
  if (n === 7) return 'Weekly';
  if (n === 14) return 'Every 2 weeks';
  if (n === 30) return 'Monthly';
  return `Every ${n} days`;
}

// ── Rotation ─────────────────────────────────────────────────────────────────
// Room owner is computed from the week number, so no rollover job and no write races.
// room = { offset: 0|1, overrides: { [mondayDate]: uid } }
export function roomOwner(room, members, T) {
  if (!members.length) return null;
  const ov = room.overrides && room.overrides[mondayOf(T)];
  if (ov && members.includes(ov)) return ov;
  return members[(weekIndex(T) + (room.offset || 0)) % members.length];
}

// 'room' follows the room's owner | 'alternate' uses task.turn | 'shared' | otherwise a pinned uid
export function assigneeOf(t, room, members, T) {
  const a = t.assign || 'room';
  if (a === 'shared') return 'shared';
  if (a === 'alternate') return members.includes(t.turn) ? t.turn : (members[0] || null);
  if (a === 'room') return room ? roomOwner(room, members, T) : 'shared';
  return a;
}

// ── History / streaks ────────────────────────────────────────────────────────
export function streakFor(history, uid, T) {
  const days = new Set(history.filter(h => h.uid === uid).map(h => h.date));
  let d = days.has(T) ? T : addDays(T, -1);
  let n = 0;
  while (days.has(d)) { n++; d = addDays(d, -1); }
  return n;
}
export function weekCount(history, uid, T) {
  const wk = mondayOf(T);
  return history.filter(h => h.uid === uid && h.date >= wk).length;
}

// ── Events ───────────────────────────────────────────────────────────────────
export function eventItems(ev) {
  return Object.entries(ev.items || {})
    .map(([id, i]) => ({ id, ...i }))
    .sort((a, b) => (a.order || 0) - (b.order || 0));
}
export function countdown(date, T) {
  const delta = diffDays(T, date);
  if (delta < 0) return { delta, label: `${-delta} day${delta === -1 ? '' : 's'} ago` };
  if (delta === 0) return { delta, label: 'Today' };
  if (delta === 1) return { delta, label: 'Tomorrow' };
  return { delta, label: `${delta} days` };
}
// Turns pasted text (one task per line, bullets/numbers allowed) into clean task names
export function parseLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(l => l.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 60);
}

// ── One-off admin tasks ──────────────────────────────────────────────────────
// Done once, never repeat. State: done | overdue | due | upcoming | nodate
export function todoStatus(todo, T) {
  if (todo.done) return { state: 'done', delta: null };
  if (!todo.due) return { state: 'nodate', delta: null };
  const delta = diffDays(T, todo.due);
  return { state: delta < 0 ? 'overdue' : delta === 0 ? 'due' : 'upcoming', delta };
}
