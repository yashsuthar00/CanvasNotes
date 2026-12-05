// Reminder cards: Done / Snooze, the in-app alert (sound, message, browser
// notification), calendar links, and the phone-notification settings.
import { useSyncExternalStore } from 'react';
import { reminderOf, reminderState, wallClock, zonedEpoch, parseAt } from '../shared/recur.mjs';
import { addElements, getState, makeElement, navigate, patchElement, setState, subscribeState, toast } from './store';
import { ROOT_ID, SYSTEM_PARENT, type El, type ReminderContent } from './types';
import { boardUrl, plainText } from './actions';
import { TYPE_LABEL } from './components/Panels';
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

// Any card with a reminder: a Reminder card, or one attached by right-click.
export const reminderFor = (id: string) => {
  const el = getState().elements[id];
  const r = reminderOf(el) as ReminderContent | null;
  return el && r ? { el, r } : null;
};

// What the reminder is called: its own title, else the card's text or kind.
export function reminderTitle(el: El, r: ReminderContent) {
  if (el.type === 'reminder' || r.title) return r.title;
  const text = plainText(el).split('\n').find((l) => l.trim())?.trim();
  return text ? (text.length > 80 ? `${text.slice(0, 79)}…` : text) : t(TYPE_LABEL[el.type]);
}

function patchReminder(id: string, patch: Partial<ReminderContent>) {
  const el = getState().elements[id];
  if (!el) return;
  if (el.type === 'reminder') patchElement(id, { content: patch });
  else if (el.remind) patchElement(id, { remind: { ...el.remind, ...patch } });
}

export function markDone(id: string) {
  const found = reminderFor(id);
  if (!found) return;
  const s = reminderState(found.r, Date.now());
  if (s.kind === 'next') return;
  patchReminder(id, { doneThrough: s.occurrence, snoozeUntil: null, snoozedFor: null });
  dismissAlert(id);
  closeNotification(id);
}

export function snooze(id: string, minutes: number | 'tomorrow') {
  const found = reminderFor(id);
  if (!found) return;
  const { r } = found;
  const s = reminderState(r, Date.now());
  if (s.kind === 'next') return;
  let until = Date.now() + (typeof minutes === 'number' ? minutes : 0) * 60_000;
  if (minutes === 'tomorrow') {
    const w = wallClock(Date.now() + 86_400_000, r.tz);
    until = zonedEpoch(w.y, w.m, w.d, 9, 0, r.tz);
  }
  patchReminder(id, { snoozedFor: s.occurrence, snoozeUntil: until });
  dismissAlert(id);
  closeNotification(id);
  remember(`${id}:soon`, `soon:${until}`);
  toast(t('Snoozed until {time}', { time: formatWhen(until, r.tz) }));
}

const two = (n: number) => String(n).padStart(2, '0');
const atString = (epoch: number, tz: string) => {
  const w = wallClock(epoch, tz);
  return `${w.y}-${two(w.m)}-${two(w.d)}T${two(w.h)}:${two(w.mi)}`;
};

// Right-click → Remind Me quick picks, as a time in this zone.
export type QuickPick = 'hour' | 'evening' | 'tomorrow' | 'monday';
export function quickAt(pick: QuickPick, tz = zone(), now = Date.now()) {
  const today = wallClock(now, tz);
  const at = (days: number, h: number) => {
    const w = wallClock(now + days * 86_400_000, tz);
    return zonedEpoch(w.y, w.m, w.d, h, 0, tz);
  };
  if (pick === 'hour') return atString(Math.ceil((now + 3_600_000) / 60_000) * 60_000, tz);
  if (pick === 'evening') return atString(at(today.h * 60 + today.mi < 19 * 60 + 30 ? 0 : 1, 20), tz);
  if (pick === 'tomorrow') return atString(at(1, 9), tz);
  return atString(at(((8 - today.wd) % 7) || 7, 9), tz);
}

// Attach (or replace) a reminder on a card.
export function setCardReminder(id: string, r: Pick<ReminderContent, 'at' | 'repeat'> & Partial<ReminderContent>) {
  const el = getState().elements[id];
  if (!el || el.type === 'reminder') return;
  const tz = r.tz || zone();
  const name = reminderTitle(el, { title: '', at: r.at, tz, repeat: r.repeat }).slice(0, 200);
  patchElement(id, { remind: { title: r.title?.trim() ?? '', name, note: r.note ?? '', tz, at: r.at, repeat: r.repeat, doneThrough: null, snoozedFor: null, snoozeUntil: null } });
  remember(`${id}:soon`, '');
  askToNotify();
  const p = parseAt(r.at);
  if (p) toast(t('Reminder set: {time}', { time: formatWhen(zonedEpoch(p.y, p.m, p.d, p.h, p.mi, tz), tz) }));
}

export function removeCardReminder(id: string) {
  patchElement(id, { remind: null });
  dismissAlert(id);
  closeNotification(id);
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
const details = (el: El, r: ReminderContent) => [r.note, `Canvas Notes: ${cardLink(el)}`].filter(Boolean).join('\n\n');

export function googleCalendarUrl(el: El, r: ReminderContent) {
  const [start, end] = span(r);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: reminderTitle(el, r), dates: `${start}/${end}`, ctz: r.tz, details: details(el, r) });
  const rule = RRULE[r.repeat];
  if (rule) q.set('recur', rule);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function openGoogleCalendar(id: string) {
  const found = reminderFor(id);
  if (!found || !parseAt(found.r.at)) return;
  window.open(googleCalendarUrl(found.el, found.r), '_blank', 'noopener');
}

const icsText = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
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

export function icsFor(el: El, r: ReminderContent) {
  const [start, end] = span(r);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const title = reminderTitle(el, r);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Canvas Notes//Reminder//EN',
    'BEGIN:VEVENT',
    `UID:${el.id}@canvasnotes`,
    `DTSTAMP:${stamp}`,
    `DTSTART;TZID=${r.tz}:${start}`,
    `DTEND;TZID=${r.tz}:${end}`,
    ...(RRULE[r.repeat] ? [RRULE[r.repeat]] : []),
    `SUMMARY:${icsText(title)}`,
    `DESCRIPTION:${icsText(details(el, r))}`,
    `URL:${cardLink(el)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:PT0M',
    `DESCRIPTION:${icsText(title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function downloadIcs(id: string) {
  const found = reminderFor(id);
  if (!found || !parseAt(found.r.at)) return;
  downloadText(`${safeFileName(reminderTitle(found.el, found.r) || 'reminder')}.ics`, icsFor(found.el, found.r), 'text/calendar');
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

// A picture of the card, when it has one (shown in pop-ups and notifications).
export function cardPicture(el: El): string | null {
  if (el.type === 'image' && el.content.src) return el.content.src;
  if (el.type === 'link' && el.content.image) return el.content.image;
  return null;
}

async function notify(el: El, r: ReminderContent, occurrence: number) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const board = boardTitle(el);
  const title = `⏰ ${reminderTitle(el, r)}`;
  const body = [[formatWhen(occurrence, r.tz), board].filter(Boolean).join(' · '), r.note].filter(Boolean).join('\n');
  const picture = cardPicture(el);
  const options = {
    ...(picture ? { image: new URL(picture, location.href).href } : {}),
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
  if (reg) return reg.showNotification(title, options).catch(() => {});
  const { actions: _, ...plain } = options;
  const n = new Notification(title, plain);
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
    const r = reminderOf(elements[a.id]);
    if (!r) return false;
    const s = reminderState(r, now);
    return a.kind === 'due' ? s.kind === 'due' && s.key === a.key : s.kind !== 'due';
  });
  for (const el of Object.values(elements)) {
    const r = reminderOf(el) as ReminderContent | null;
    if (!r || (el.type === 'reminder' && !r.title)) continue;
    const s = reminderState(r, now);
    if (s.kind === 'due') {
      if (seen[el.id] === s.key) continue;
      remember(el.id, s.key);
      next = [...next.filter((a) => a.id !== el.id), { id: el.id, kind: 'due', key: s.key }];
      // Long overdue (the app was closed): show it, but no sound or system pop-up.
      if (now - s.at < 10 * 60_000) {
        chime();
        void notify(el, r, s.occurrence);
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
  maybeAskPhoneSetup();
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

function patchRoot(content: { notify?: NotifySettings | null; notifyAsked?: boolean }) {
  const root = getState().elements[ROOT_ID];
  if (root?.type === 'board') patchElement(ROOT_ID, { content }, { history: false });
  else addElements([makeElement('board', { id: ROOT_ID, parentId: SYSTEM_PARENT, content: { title: 'Home', ...content } })], { select: false });
}

export function saveNotifySettings(topic: string) {
  patchRoot({ notify: topic ? { topic, appUrl: location.origin } : null, notifyAsked: true });
}

// After the first reminder (once, on any device): offer to set up phone alerts.
export function maybeAskPhoneSetup() {
  const { readOnly, elements } = getState();
  const root = elements[ROOT_ID];
  if (readOnly || notifySettings() || (root?.type === 'board' && root.content.notifyAsked)) return;
  patchRoot({ notifyAsked: true });
  setState({ modal: { kind: 'phoneSetup' } });
}

// A topic you can remember but nobody can guess: five random words and a
// number, e.g. "amber-falcon-river-velvet-orbit-4821" (about 50 bits of chance).
const WORDS = (
  'amber anchor apple arrow aspen atlas autumn badge bamboo banner basil beacon berry birch bison blaze bloom border breeze brick bridge brook bubble cabin cactus camel candle canyon carbon cargo castle cedar cello chalk cherry cider cinder citrus clover cobalt comet copper coral cotton crane crater crystal cube dahlia daisy delta denim desert dragon drift dune eagle ember emerald falcon feather fern fiddle fig flame flint forest fossil fox frost galaxy garnet gecko ginger glacier globe granite grape gravel harbor hazel heron honey horizon husky iceberg indigo iris island ivory jade jasmine jelly juniper kayak kettle kiwi koala lagoon lantern lava lemon lily linen lotus lunar magnet mango maple marble meadow melon meteor mint mirror monsoon moss nectar needle nickel nova oak oasis ocean olive onyx opal orbit orchid otter owl paddle panda paper parrot pearl pebble pepper petal pilot pine planet plum polar poppy prism pumpkin quartz quill rabbit radar rain raven reef ribbon river robin rocket ruby saffron sage salmon sand satin saturn scarlet shadow shell silver sketch sky slate snow sonic spark spruce squid star stone storm sugar summit sun swan tango thistle thunder tiger timber topaz tulip tundra turtle velvet violet walnut willow winter wolf yarrow zebra zephyr'
).split(' ');
export function randomTopic() {
  const words: string[] = [];
  const pick = new Uint32Array(1);
  while (words.length < 5) {
    crypto.getRandomValues(pick);
    const word = WORDS[pick[0] % WORDS.length];
    if (!words.includes(word)) words.push(word);
  }
  crypto.getRandomValues(pick);
  return `${words.join('-')}-${1000 + (pick[0] % 9000)}`;
}
export const validTopic = (topic: string) => /^[\w-]{6,64}$/.test(topic);
