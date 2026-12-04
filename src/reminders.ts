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
  dismissAlert(id);
  closeNotification(id);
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
  dismissAlert(id);
  closeNotification(id);
  remember(`${id}:soon`, `soon:${until}`);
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

// The pop-overs at the top right: "coming up in 5 minutes" and "due now".
export interface Alert {
  id: string;
  kind: 'soon' | 'due';
  key: string;
}
let alerts: Alert[] = [];
const alertListeners = new Set<() => void>();
function setAlerts(next: Alert[]) {
  alerts = next;
  alertListeners.forEach((l) => l());
}
export const useAlerts = () =>
  useSyncExternalStore(
    (fn) => {
      alertListeners.add(fn);
      return () => alertListeners.delete(fn);
    },
    () => alerts,
  );
export const dismissAlert = (id: string) => setAlerts(alerts.filter((a) => a.id !== id));
const SOON_MS = 5 * 60_000;

const ALERTED = 'cn:reminders-alerted';
function alerted(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(ALERTED) || '{}');
  } catch {
    return {};
  }
}
function remember(slot: string, key: string) {
  const all = alerted();
  all[slot] = key;
  try {
    localStorage.setItem(ALERTED, JSON.stringify(all));
  } catch {}
}

function chime(soft = false) {
  try {
    const ctx = new AudioContext();
    const tone = (freq: number, at: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(soft ? 0.08 : 0.25, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.55);
    };
    tone(880, 0);
    if (!soft) tone(1175, 0.18);
    setTimeout(() => void ctx.close(), 1200);
  } catch {}
}

export function goToCard(el: El) {
  navigate(el.parentId);
  setState({ focusRequest: { id: el.id, nonce: Date.now() } });
}

export const boardTitle = (el: El) => {
  const b = getState().elements[el.parentId];
  return b?.type === 'board' ? b.content.title : '';
};

// A service worker lets the system notification carry Done and Snooze buttons.
let worker: Promise<ServiceWorkerRegistration | null> = Promise.resolve(null);
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && isSecureContext) {
  worker = navigator.serviceWorker.register('/sw.js').catch(() => null);
  navigator.serviceWorker.addEventListener('message', (e) => {
    const { type, action, id } = e.data || {};
    if (type === 'reminder' && typeof id === 'string') act(action, id);
  });
}
function act(action: string, id: string) {
  const el = getState().elements[id];
  if (!el) return;
  if (action === 'done') markDone(id);
  else if (action === 'snooze') snooze(id, 5);
  else goToCard(el);
}
// Opened from a notification while no tab was open: "#/b/x/c/y?reminder=done".
const fromLink = typeof location !== 'undefined' ? location.hash.match(/\?reminder=(done|snooze)$/) : null;
if (fromLink) history.replaceState(null, '', location.href.replace(/\?reminder=\w+$/, ''));

async function notify(el: ElementOf<'reminder'>, occurrence: number) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const board = boardTitle(el);
  const body = [[formatWhen(occurrence, el.content.tz), board].filter(Boolean).join(' · '), el.content.note].filter(Boolean).join('\n');
  const options = {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: `reminder-${el.id}`,
    requireInteraction: true,
    data: { id: el.id, url: `${location.origin}/#/b/${el.parentId}/c/${el.id}` },
    actions: [
      { action: 'done', title: t('Done') },
      { action: 'snooze', title: t('Snooze 5 min') },
    ],
  };
  const reg = await worker;
  if (reg) return reg.showNotification(`⏰ ${el.content.title}`, options).catch(() => {});
  const { actions: _, ...plain } = options;
  const n = new Notification(`⏰ ${el.content.title}`, plain);
  n.onclick = () => {
    window.focus();
    goToCard(el);
    n.close();
  };
}

function closeNotification(id: string) {
  void worker.then((reg) => reg?.getNotifications({ tag: `reminder-${id}` }).then((list) => list.forEach((n) => n.close())));
}

// Each tick: pop up what is due now, and what comes up in the next 5 minutes.
function checkDue() {
  const { elements, loaded, readOnly } = getState();
  if (!loaded || readOnly) return;
  const seen = alerted();
  const now = Date.now();
  let next = alerts.filter((a) => {
    const el = elements[a.id];
    if (el?.type !== 'reminder' || el.section !== 'canvas') return false;
    const s = reminderState(el.content, now);
    return a.kind === 'due' ? s.kind === 'due' && s.key === a.key : s.kind !== 'due';
  });
  for (const el of Object.values(elements)) {
    if (el.type !== 'reminder' || el.section !== 'canvas' || !el.content.title) continue;
    const s = reminderState(el.content, now);
    if (s.kind === 'due') {
      if (seen[el.id] === s.key) continue;
      remember(el.id, s.key);
      next = [...next.filter((a) => a.id !== el.id), { id: el.id, kind: 'due', key: s.key }];
      // Long overdue (the app was closed): show it, but no sound or system pop-up.
      if (now - s.at < 10 * 60_000) {
        chime();
        void notify(el, s.occurrence);
      }
    } else if (s.at !== null && s.at - now <= SOON_MS && s.at > now) {
      const key = `soon:${s.at}`;
      if (seen[`${el.id}:soon`] === key) continue;
      remember(`${el.id}:soon`, key);
      next = [...next.filter((a) => a.id !== el.id), { id: el.id, kind: 'soon', key }];
      chime(true);
    }
  }
  if (next.length !== alerts.length || next.some((a, i) => a !== alerts[i])) setAlerts(next);
}
let started = false;
subscribeState(() => {
  if (getState().loaded && !started) {
    started = true;
    setTimeout(() => {
      if (fromLink && cardFromHash()) act(fromLink[1], cardFromHash()!);
      checkDue();
    }, 1500);
  }
});
const cardFromHash = () => location.hash.match(/^#\/b\/[\w-]+\/c\/([\w-]+)/)?.[1] ?? null;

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
