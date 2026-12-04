import { useEffect, useRef } from 'react';
import { reminderState } from '../../shared/recur.mjs';
import { t } from '../i18n';
import { patchElement, startEditing, useStore } from '../store';
import type { ElementOf, ReminderContent } from '../types';
import { askToNotify, formatWhen, markDone, openGoogleCalendar, REPEAT_LABELS, snooze, useNow, zone } from '../reminders';

const Bell = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />
  </svg>
);
const Calendar = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
    <rect x="4" y="5" width="16" height="15" rx="2" />
    <path d="M4 10h16M9 3v4M15 3v4M12 13v4M10 15h4" />
  </svg>
);

function Form({ el }: { el: ElementOf<'reminder'> }) {
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const c = el.content;
  // Changing when it happens starts it afresh (no longer done or snoozed).
  const set = (patch: Partial<ReminderContent>) =>
    patchElement(el.id, { content: 'at' in patch || 'repeat' in patch ? { ...patch, doneThrough: null, snoozeUntil: null, snoozedFor: null } : patch }, { coalesce: `reminder:${el.id}` });
  const save = () => {
    askToNotify();
    startEditing(null);
  };
  const past = c.repeat === 'none' && reminderState(c, Date.now()).kind === 'due' && !c.doneThrough;
  return (
    <div className="reminder-form" data-editor onKeyDown={(e) => {
        if (e.key === 'Escape') startEditing(null);
        else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA' && c.title.trim()) save();
      }}>
      <input ref={title} className="reminder-title-input" placeholder={t('Remind me to…')} value={c.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} />
      <div className="reminder-fields">
        <input type="datetime-local" aria-label={t('When')} value={c.at} onChange={(e) => e.target.value && set({ at: e.target.value, tz: zone() })} />
        <select aria-label={t('Repeat')} value={c.repeat} onChange={(e) => set({ repeat: e.target.value as ReminderContent['repeat'] })}>
          {(Object.keys(REPEAT_LABELS) as ReminderContent['repeat'][]).map((r) => (
            <option key={r} value={r}>
              {t(REPEAT_LABELS[r])}
            </option>
          ))}
        </select>
      </div>
      {past && <p className="reminder-warn">{t('That time has passed: it will ring right away.')}</p>}
      <textarea placeholder={t('Details (optional)')} rows={2} maxLength={2000} value={c.note ?? ''} onChange={(e) => set({ note: e.target.value })} />
      <div className="reminder-actions">
        <button className="primary" onClick={save} disabled={!c.title.trim()}>
          {t('Save')}
        </button>
      </div>
    </div>
  );
}

export function ReminderBody({ el, editing }: { el: ElementOf<'reminder'>; editing: boolean }) {
  const now = useNow();
  const readOnly = useStore((s) => s.readOnly);
  const c = el.content;
  if (editing && !readOnly) return <div className="card reminder">{<Form el={el} />}</div>;
  const s = reminderState(c, Math.max(now, Date.now() - 1));
  const finished = s.kind === 'next' && s.at === null;
  const when =
    s.kind === 'due'
      ? t('Due {time}', { time: formatWhen(s.occurrence, c.tz) })
      : s.kind === 'snoozed'
        ? t('Snoozed until {time}', { time: formatWhen(s.at, c.tz) })
        : !c.at
          ? t('No time set')
          : finished
          ? t('Done')
          : formatWhen(s.at!, c.tz);
  return (
    <div className={`card reminder ${s.kind === 'due' ? 'due' : ''} ${finished ? 'finished' : ''}`}>
      <div className="reminder-head">
        <span className="reminder-bell">
          <Bell />
        </span>
        <div className="reminder-text">
          <div className="reminder-title">{c.title || t('Reminder')}</div>
          <div className="reminder-when">
            {when}
            {c.repeat !== 'none' && ` · ${t(REPEAT_LABELS[c.repeat])}`}
          </div>
        </div>
        {!readOnly && (
          <button data-nodrag className="reminder-icon" title={t('Add to Google Calendar')} aria-label={t('Add to Google Calendar')} onClick={() => openGoogleCalendar(el.id)}>
            <Calendar />
          </button>
        )}
      </div>
      {c.note && <div className="reminder-note">{c.note}</div>}
      {s.kind !== 'next' && !readOnly && (
        <div className="reminder-actions">
          <button data-nodrag className="primary" onClick={() => markDone(el.id)}>
            {t('Done')}
          </button>
          <button data-nodrag onClick={() => snooze(el.id, 10)}>{t('10 min')}</button>
          <button data-nodrag onClick={() => snooze(el.id, 60)}>{t('1 hour')}</button>
          <button data-nodrag onClick={() => snooze(el.id, 'tomorrow')}>{t('Tomorrow')}</button>
        </div>
      )}
    </div>
  );
}
