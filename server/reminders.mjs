// Phone notifications for reminder cards, through ntfy (https://ntfy.sh or a
// server of your own). Every half minute it looks for reminders that are due
// and sends each alert once. Reminders that came due while the server was off
// are sent when it starts again, marked "Missed".
import { reminderOf, reminderState } from '../shared/recur.mjs';

const MISSED_MS = 3 * 60_000;
// Older than this when first noticed: too stale to send at all.
const STALE_MS = 24 * 60 * 60_000;
export const validTopic = (topic) => typeof topic === 'string' && /^[\w-]{6,64}$/.test(topic);

export function createReminders({ store, lockAround = () => null, ntfyUrl = 'https://ntfy.sh', tickMs = 30_000, log = () => {}, fetchImpl = fetch }) {
  let running = false;

  async function send(topic, message) {
    const res = await fetchImpl(ntfyUrl.replace(/\/$/, ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic, ...message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  }

  async function tick(now = Date.now()) {
    if (running) return;
    running = true;
    try {
      for (const { userId, el } of store.reminders()) {
        const r = reminderOf(el);
        const title = r && (el.type === 'reminder' ? r.title : r.title || r.name || 'Reminder');
        if (!r || !title) continue;
        const s = reminderState(r, now);
        if (s.kind !== 'due' || store.reminderSent(userId, el.id, s.key)) continue;
        const notify = store.element(userId, 'root')?.content?.notify;
        if (!validTopic(notify?.topic)) continue;
        if (now - s.at > STALE_MS) {
          store.markReminderSent(userId, el.id, s.key, now);
          continue;
        }
        const board = store.element(userId, el.parentId);
        const app = /^https?:\/\/[^\s/]+$/.test(notify.appUrl || '') ? notify.appUrl : null;
        const missed = now - s.at > MISSED_MS;
        // A reminder on a locked board still rings, but doesn't say what it is.
        const locked = lockAround(userId, el.parentId);
        const text = locked
          ? { title: 'Reminder on a locked board', message: locked.content?.title ? `On ${locked.content.title}` : 'Unlock the board to see it.' }
          : { title, message: r.note || (board?.content?.title ? `On ${board.content.title}` : 'Canvas Notes reminder') };
        try {
          await send(notify.topic, {
            title: `${missed ? 'Missed: ' : ''}${text.title}`.slice(0, 250),
            message: text.message.slice(0, 2000),
            tags: ['alarm_clock'],
            priority: missed ? 3 : 4,
            ...(app ? { click: `${app}/#/b/${el.parentId}/c/${el.id}` } : {}),
          });
          store.markReminderSent(userId, el.id, s.key, now);
        } catch (err) {
          log(`Reminder not sent (will retry): ${err.message}`);
        }
      }
      store.pruneReminderSent(now - 90 * 24 * 60 * 60_000);
    } finally {
      running = false;
    }
  }

  return {
    tick,
    send,
    start() {
      setTimeout(() => void tick(), Math.min(3000, tickMs)).unref();
      setInterval(() => void tick(), tickMs).unref();
    },
  };
}
