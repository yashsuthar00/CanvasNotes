// Reminder cards: Done / Snooze, the in-app alert (sound, message, browser
// notification), calendar links, and the phone-notification settings.
import { useSyncExternalStore } from 'react';
import { reminderState, wallClock, zonedEpoch, parseAt } from '../shared/recur.mjs';
import { addElements, getState, makeElement, navigate, patchElement, setState, subscribeState, toast } from './store';
import { ROOT_ID, SYSTEM_PARENT, type El, type ElementOf, type ReminderContent } from './types';
import { boardUrl } from './actions';
import { downloadText, safeFileName } from './markdown';
import { getLang, t } from './i18n';

export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// The next whole hour, as a datetime-local value.
export function nextHour(tz = zone()) {
  const w = wallClock(Date.now() + 3_600_000, tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${w.y}-${two(w.m)}-${two(w.d)}T${two(w.h)}:00`;
}

// ---------------------------------------------------------------- a clock for the cards

let now = Date.now();
const clockListeners = new Set<() => void>();
setInterval(() => {
  now = Date.now();
  clockListeners.forEach((l) => l());
  checkDue();
}, 15_000);
export const useNow = () =>
  useSyncExternalStore(
    (fn) => {
      clockListeners.add(fn);
      return () => clockListeners.delete(fn);
    },
    () => now,
  );

// ---------------------------------------------------------------- actions

const reminder = (id: string) => {
  const el = getState().elements[id];
  return el?.type === 'reminder' ? el : null;
};

export function markDone(id: string) {
  const el = reminder(id);
  if (!el) return;
  const s = reminderState(el.content, Date.now());
  if (s.kind === 'next') return;
  patchElement(id, { content: { doneThrough: s.occurrence, snoozeUntil: null, snoozedFor: null } });
}

export function snooze(id: string, minutes: number | 'tomorrow') {
  const el = reminder(id);
  if (!el) return;
  const s = reminderState(el.content, Date.now());
  if (s.kind === 'next') return;
  let until = Date.now() + (typeof minutes === 'number' ? minutes : 0) * 60_000;
  if (minutes === 'tomorrow') {
    const w = wallClock(Date.now() + 86_400_000, el.content.tz);
    until = zonedEpoch(w.y, w.m, w.d, 9, 0, el.content.tz);
  }
  patchElement(id, { content: { snoozedFor: s.occurrence, snoozeUntil: until } });
  toast(t('Snoozed until {time}', { time: formatWhen(until, el.content.tz) }));
}

export function formatWhen(epoch: number, tz: string) {
  const lang = getLang();
  const date = new Date(epoch);
  const day = (e: number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(e));
  const time = new Intl.DateTimeFormat(lang, { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(date);
  if (day(epoch) === day(Date.now())) return t('Today {time}', { time });
  if (day(epoch) === day(Date.now() + 86_400_000)) return t('Tomorrow {time}', { time });
  const sameYear = wallClock(epoch, tz).y === wallClock(Date.now(), tz).y;
  return new Intl.DateTimeFormat(lang, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' }).format(date);
}

export const REPEAT_LABELS: Record<ReminderContent['repeat'], string> = {
  none: 'Once',
  daily: 'Every day',
  weekdays: 'Every weekday',
  weekly: 'Every week',
  monthly: 'Every month',
};

// ---------------------------------------------------------------- calendars

const RRULE: Record<ReminderContent['repeat'], string> = {
  none: '',
  daily: 'RRULE:FREQ=DAILY',
  weekdays: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'RRULE:FREQ=WEEKLY',
  monthly: 'RRULE:FREQ=MONTHLY',
};

// Calendar times as "20261205T090000", wall clock in the reminder's zone, plus 30 minutes for the end.
function span(c: ReminderContent) {
  const a = parseAt(c.at)!;
  const start = zonedEpoch(a.y, a.m, a.d, a.h, a.mi, c.tz);
  const fmt = (e: number) => {
    const w = wallClock(e, c.tz);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${w.y}${two(w.m)}${two(w.d)}T${two(w.h)}${two(w.mi)}00`;
  };
  return [fmt(start), fmt(start + 30 * 60_000)];
}

const cardLink = (el: El) => `${boardUrl(el.parentId)}/c/${el.id}`;
const details = (el: ElementOf<'reminder'>) => [el.content.note, `Canvas Notes: ${cardLink(el)}`].filter(Boolean).join('\n\n');

export function googleCalendarUrl(el: ElementOf<'reminder'>) {
  const [start, end] = span(el.content);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: el.content.title, dates: `${start}/${end}`, ctz: el.content.tz, details: details(el) });
  const rule = RRULE[el.content.repeat];
  if (rule) q.set('recur', rule);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function openGoogleCalendar(id: string) {
  const el = reminder(id);
  if (!el || !parseAt(el.content.at)) return;
  window.open(googleCalendarUrl(el), '_blank', 'noopener');
}

const icsText = (s: string) => s.replace(/[\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
// Lines longer than 75 bytes are folded, as the format asks (never inside a character).
function fold(line: string) {
  const out: string[] = [];
  let part = '';
  let bytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(part);
      part = '';
      bytes = 0;
    }
    part += ch;
    bytes += n;
  }
  out.push(part);
  return out.join('\r\n ');
}

export function icsFor(el: ElementOf<'reminder'>) {
  const [start, end] = span(el.content);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const tz = el.content.tz;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Canvas Notes//Reminder//EN',
    'BEGIN:VEVENT',
    `UID:${el.id}@canvasnotes`,
    `DTSTAMP:${stamp}`,
    `DTSTART;TZID=${tz}:${start}`,
    `DTEND;TZID=${tz}:${end}`,
    ...(RRULE[el.content.repeat] ? [RRULE[el.content.repeat]] : []),
    `SUMMARY:${icsText(el.content.title)}`,
    `DESCRIPTION:${icsText(details(el))}`,
    `URL:${cardLink(el)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:PT0M',
    `DESCRIPTION:${icsText(el.content.title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function downloadIcs(id: string) {
  const el = reminder(id);
  if (!el || !parseAt(el.content.at)) return;
  downloadText(`${safeFileName(el.content.title || 'reminder')}.ics`, icsFor(el), 'text/calendar');
}

// ---------------------------------------------------------------- alerts in the app

const ALERTED = 'cn:reminders-alerted';
function alerted(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(ALERTED) || '{}');
  } catch {
    return {};
  }
}
function remember(id: string, key: string) {
  const all = alerted();
  all[id] = key;
  try {
    localStorage.setItem(ALERTED, JSON.stringify(all));
  } catch {}
}

function chime() {
  try {
    const ctx = new AudioContext();
    const tone = (freq: number, at: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.55);
    };
    tone(880, 0);
    tone(1175, 0.18);
    setTimeout(() => void ctx.close(), 1200);
  } catch {}
}

export function goToCard(el: El) {
  navigate(el.parentId);
  setState({ focusRequest: { id: el.id, nonce: Date.now() } });
}

// The first time the app sees a reminder due (this browser), it rings once.
function checkDue() {
  const { elements, loaded, readOnly } = getState();
  if (!loaded || readOnly) return;
  const seen = alerted();
  for (const el of Object.values(elements)) {
    if (el.type !== 'reminder' || el.section !== 'canvas' || !el.content.title) continue;
    const s = reminderState(el.content, Date.now());
    if (s.kind !== 'due' || seen[el.id] === s.key) continue;
    remember(el.id, s.key);
    // Long overdue (the app was closed): mention it, but no sound or pop-up.
    const fresh = Date.now() - s.at < 10 * 60_000;
    toast(`⏰ ${el.content.title}`);
    if (!fresh) continue;
    chime();
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(el.content.title, { body: el.content.note || t('Reminder'), tag: `reminder-${el.id}` });
      n.onclick = () => {
        window.focus();
        goToCard(el);
        n.close();
      };
    }
  }
}
subscribeState(() => {
  if (getState().loaded && !started) {
    started = true;
    setTimeout(checkDue, 1500);
  }
});
let started = false;

// Asked once, when the first reminder is saved (it needs a click to ask).
export function askToNotify() {
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission().catch(() => {});
}

// ---------------------------------------------------------------- phone notifications (ntfy)

export interface NotifySettings {
  topic: string;
  appUrl: string;
}

export function notifySettings(): NotifySettings | null {
  const root = getState().elements[ROOT_ID];
  return (root?.type === 'board' && root.content.notify) || null;
}

export function saveNotifySettings(topic: string) {
  const notify = topic ? { topic, appUrl: location.origin } : null;
  const root = getState().elements[ROOT_ID];
  if (root?.type === 'board') patchElement(ROOT_ID, { content: { notify } });
  else addElements([makeElement('board', { id: ROOT_ID, parentId: SYSTEM_PARENT, content: { title: 'Home', notify } })], { select: false });
}

export const randomTopic = () => `canvasnotes-${Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('')}`;
export const validTopic = (topic: string) => /^[\w-]{6,64}$/.test(topic);
