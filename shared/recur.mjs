// When a reminder is due. Used by the browser (cards, alerts, calendar links)
// and by the server (phone notifications), so both always agree.
//
// A reminder is a wall-clock time in a time zone ("2026-12-05T09:00" in
// "Asia/Kolkata") plus a repeat rule. Repeats follow the wall clock, so a
// daily 9:00 stays at 9:00 across daylight-saving changes.

export const REPEATS = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];
const DAY = 86_400_000;

const formats = new Map();
function format(tz) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    formats.set(tz, f);
  }
  return f;
}

export function validZone(tz) {
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}

// The wall clock in `tz` at an instant.
export function wallClock(epoch, tz) {
  const p = Object.fromEntries(format(tz).formatToParts(new Date(epoch)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

// The instant a wall-clock time in `tz` happens.
export function zonedEpoch(y, m, d, h, mi, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let epoch = want;
  // Two rounds settle the offset, even next to a daylight-saving change.
  for (let i = 0; i < 2; i++) {
    const w = wallClock(epoch, tz);
    epoch += want - Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
  }
  return epoch;
}

export function parseAt(at) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(at || '');
  return m ? { y: +m[1], m: +m[2], d: +m[3], h: +m[4], mi: +m[5] } : null;
}

const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekday = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

// Does the reminder happen on this calendar day?
function onDay(rule, a, y, m, d) {
  const date = Date.UTC(y, m - 1, d);
  const start = Date.UTC(a.y, a.m - 1, a.d);
  if (date < start) return false;
  switch (rule) {
    case 'daily':
      return true;
    case 'weekdays':
      return weekday(y, m, d) % 6 !== 0;
    case 'weekly':
      return weekday(y, m, d) === weekday(a.y, a.m, a.d);
    case 'monthly':
      return d === Math.min(a.d, daysIn(y, m)); // the 31st becomes the last day of short months
    default:
      return date === start;
  }
}

function step(y, m, d, by) {
  const t = new Date(Date.UTC(y, m - 1, d) + by * DAY);
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}

// The latest time the reminder happened at or before `now` (null if never).
export function latestOccurrence(r, now) {
  const a = parseAt(r.at);
  if (!a || !r.tz || !validZone(r.tz)) return null;
  if (!r.repeat || r.repeat === 'none') {
    const t = zonedEpoch(a.y, a.m, a.d, a.h, a.mi, r.tz);
    return t <= now ? t : null;
  }
  const w = wallClock(now, r.tz);
  let [y, m, d] = [w.y, w.m, w.d];
  for (let i = 0; i < 64; i++, [y, m, d] = step(y, m, d, -1)) {
    if (!onDay(r.repeat, a, y, m, d)) continue;
    const t = zonedEpoch(y, m, d, a.h, a.mi, r.tz);
    if (t <= now) return t;
  }
  return null;
}

// The first time it happens after `after` (null if never again).
export function nextOccurrence(r, after) {
  const a = parseAt(r.at);
  if (!a || !r.tz || !validZone(r.tz)) return null;
  if (!r.repeat || r.repeat === 'none') {
    const t = zonedEpoch(a.y, a.m, a.d, a.h, a.mi, r.tz);
    return t > after ? t : null;
  }
  const w = wallClock(Math.max(after, zonedEpoch(a.y, a.m, a.d, 0, 0, r.tz) - DAY), r.tz);
  let [y, m, d] = [w.y, w.m, w.d];
  for (let i = 0; i < 64; i++, [y, m, d] = step(y, m, d, 1)) {
    if (!onDay(r.repeat, a, y, m, d)) continue;
    const t = zonedEpoch(y, m, d, a.h, a.mi, r.tz);
    if (t > after) return t;
  }
  return null;
}

// Where the reminder stands at `now`:
//   due     — it should be ringing; `at` is when it started, `key` names this alert
//   snoozed — put off until `at`
//   next    — waiting for `at` (null once a one-off reminder is done)
export function reminderState(r, now) {
  const occ = latestOccurrence(r, now);
  const open = occ !== null && occ > (r.doneThrough ?? -Infinity);
  if (open && r.snoozedFor === occ && r.snoozeUntil) {
    if (r.snoozeUntil > now) return { kind: 'snoozed', at: r.snoozeUntil, occurrence: occ };
    return { kind: 'due', at: r.snoozeUntil, occurrence: occ, key: `${occ}:${r.snoozeUntil}` };
  }
  if (open) return { kind: 'due', at: occ, occurrence: occ, key: `${occ}` };
  return { kind: 'next', at: nextOccurrence(r, now), occurrence: null };
}

// The reminder an element carries: a Reminder card's own content, or one
// attached to any other card (`remind`). Null when there is none.
export function reminderOf(el) {
  if (!el || el.section === 'trash') return null;
  const r = el.type === 'reminder' ? el.content : el.remind;
  return r && r.at && r.tz ? r : null;
}
