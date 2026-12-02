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

// ── Groceries ────────────────────────────────────────────────────────────────
export const AISLES = [
  { id: 'produce', name: 'Produce', icon: '🥬' },
  { id: 'dairy', name: 'Dairy and eggs', icon: '🥛' },
  { id: 'meat', name: 'Meat and fish', icon: '🥩' },
  { id: 'bakery', name: 'Bakery', icon: '🍞' },
  { id: 'pantry', name: 'Pantry', icon: '🥫' },
  { id: 'frozen', name: 'Frozen', icon: '🧊' },
  { id: 'household', name: 'Household', icon: '🧻' },
  { id: 'other', name: 'Other', icon: '🛒' }
];

// Phrases that must win over single-word matches (e.g. "peanut butter" is not dairy)
const SPECIAL = [
  ['peanut butter', 'pantry'], ['almond butter', 'pantry'], ['almond milk', 'pantry'], ['oat milk', 'pantry'],
  ['soy milk', 'pantry'], ['coconut milk', 'pantry'], ['coconut water', 'pantry'], ['canned tuna', 'pantry'],
  ['tomato sauce', 'pantry'], ['tomato paste', 'pantry'], ['pasta sauce', 'pantry'], ['hot sauce', 'pantry'],
  ['chicken broth', 'pantry'], ['beef broth', 'pantry'], ['chicken stock', 'pantry'], ['baking soda', 'pantry'],
  ['baking powder', 'pantry'], ['cornstarch', 'pantry'], ['corn starch', 'pantry'], ['corn flakes', 'pantry'],
  ['cream cheese', 'dairy'], ['sour cream', 'dairy'], ['ice cream', 'frozen'], ['bread crumbs', 'pantry'],
  ['dish soap', 'household'], ['hand soap', 'household'], ['tuna', 'pantry']
];
// Matched as word prefixes, so "apple" also finds "apples"
const KEYWORDS = [
  ['frozen', ['frozen', 'popsicle', 'gelato']],
  ['produce', ['apple', 'banana', 'orange', 'lemon', 'lime', 'avocado', 'tomato', 'onion', 'garlic', 'potato', 'carrot',
    'celery', 'lettuce', 'spinach', 'kale', 'broccoli', 'cauliflower', 'cucumber', 'pepper', 'mushroom', 'berr', 'strawberr',
    'blueberr', 'raspberr', 'blackberr', 'cranberr',
    'grape', 'melon', 'watermelon', 'mango', 'pineapple', 'ginger', 'cilantro', 'parsley', 'basil', 'herb',
    'zucchini', 'squash', 'butternut', 'eggplant', 'corn', 'cabbage', 'salad', 'pear', 'peach', 'plum', 'kiwi',
    'asparagus', 'beet', 'radish', 'leek', 'shallot', 'scallion', 'yam', 'cherr', 'mint', 'rhubarb', 'pumpkin']],
  ['meat', ['chicken', 'beef', 'pork', 'steak', 'bacon', 'sausage', 'ham', 'turkey', 'salmon', 'fish', 'shrimp',
    'cod', 'lamb', 'ground', 'mince', 'ribs', 'prawn', 'deli', 'halibut', 'trout']],
  ['bakery', ['bread', 'bagel', 'bun', 'roll', 'tortilla', 'pita', 'muffin', 'croissant', 'baguette', 'cake', 'donut', 'naan']],
  ['dairy', ['milk', 'cheese', 'cheddar', 'mozzarella', 'parmesan', 'feta', 'yogurt', 'yoghurt', 'butter', 'cream', 'egg', 'cottage', 'kefir', 'margarine', 'creamer', 'half and half']],
  ['household', ['paper towel', 'toilet', 'tissue', 'soap', 'detergent', 'sponge', 'bleach', 'cleaner', 'trash', 'garbage',
    'foil', 'cling', 'ziploc', 'bag', 'shampoo', 'conditioner', 'toothpaste', 'toothbrush', 'deodorant', 'razor', 'diaper',
    'laundry', 'softener', 'batter', 'light bulb', 'candle', 'napkin', 'wipes', 'lotion', 'floss', 'mouthwash', 'dishwasher']],
  ['pantry', ['rice', 'pasta', 'noodle', 'flour', 'sugar', 'salt', 'oil', 'vinegar', 'sauce', 'ketchup', 'mustard', 'mayo',
    'cereal', 'oat', 'granola', 'bean', 'lentil', 'chickpea', 'soup', 'broth', 'stock', 'can', 'coffee', 'tea', 'jam',
    'honey', 'syrup', 'spice', 'cracker', 'chip', 'snack', 'nut', 'almond', 'cookie', 'chocolate', 'salsa', 'olive',
    'pickle', 'baking', 'yeast', 'cocoa', 'juice', 'soda', 'water', 'wine', 'beer', 'seasoning', 'quinoa', 'couscous']]
];
export function guessAisle(name) {
  const n = ' ' + String(name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  for (const [phrase, aisle] of SPECIAL) if (n.includes(' ' + phrase)) return aisle;
  for (const [aisle, words] of KEYWORDS) if (words.some(w => n.includes(' ' + w))) return aisle;
  return 'other';
}

// "2 milk", "3x eggs", "eggs x3" -> quantity; "2 lb carrots" keeps the unit as part of the name
const UNIT = /^(lbs?|kg|g|oz|ml|l|dozen|pk|pack|packs|bag|bags|can|cans|bottle|bottles|box|boxes|jar|jars|loaf|loaves)\b/i;
export function parseGrocery(line) {
  let s = String(line || '').replace(/\s+/g, ' ').trim(), qty = 1, m;
  if ((m = s.match(/^(\d{1,3})\s*[x\u00d7]?\s+(.+)$/i)) && !UNIT.test(m[2])) { qty = +m[1]; s = m[2]; }
  else if ((m = s.match(/^(.+?)\s*[x\u00d7]\s*(\d{1,3})$/i))) { s = m[1]; qty = +m[2]; }
  s = s.trim(); if (!s) return null;
  return { name: s.charAt(0).toUpperCase() + s.slice(1), qty: Math.max(1, Math.min(99, qty)) };
}
// Pasted lists and comma-separated typing both work
export function parseGroceryList(text) {
  return parseLines(text).flatMap(l => l.split(',')).map(parseGrocery).filter(Boolean);
}
// Same item typed two ways ("Apple" / "apples") should match
export function groceryKey(name) {
  let k = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (k.length > 3) {
    if (k.endsWith('ies')) k = k.slice(0, -3) + 'y';
    else if (k.endsWith('oes')) k = k.slice(0, -2);
    else if (k.endsWith('s') && !k.endsWith('ss')) k = k.slice(0, -1);
  }
  return k;
}
