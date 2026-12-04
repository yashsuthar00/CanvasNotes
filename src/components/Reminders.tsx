// The bell in the top bar (every reminder that is due or coming up, on any
// board) and the pop-overs that appear when one is about to come or is due.
import { useEffect, useRef, useState } from 'react';
import { reminderState } from '../../shared/recur.mjs';
import { t } from '../i18n';
import { useStore } from '../store';
import type { ElementOf } from '../types';
import { boardTitle, dismissAlert, formatWhen, goToCard, markDone, REPEAT_LABELS, snooze, useAlerts, useNow } from '../reminders';

const BELL = 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0';

type Row = { el: ElementOf<'reminder'>; state: ReturnType<typeof reminderState> };

function useReminders(now: number) {
  const elements = useStore((s) => s.elements);
  const rows: Row[] = [];
  for (const el of Object.values(elements)) {
    if (el.type !== 'reminder' || el.section !== 'canvas' || !el.content.title || !el.content.at) continue;
    rows.push({ el, state: reminderState(el.content, now) });
  }
  const due = rows.filter((r) => r.state.kind === 'due').sort((a, b) => a.state.at! - b.state.at!);
  const upcoming = rows.filter((r) => r.state.kind !== 'due' && r.state.at !== null).sort((a, b) => a.state.at! - b.state.at!);
  return { due, upcoming };
}

function Actions({ el, onOpen, onDismiss }: { el: ElementOf<'reminder'>; onOpen?: () => void; onDismiss?: () => void }) {
  return (
    <div className="rem-actions">
      <button className="primary" onClick={() => markDone(el.id)}>
        {t('Done')}
      </button>
      <button onClick={() => snooze(el.id, 5)}>{t('5 min')}</button>
      <button onClick={() => snooze(el.id, 60)}>{t('1 hour')}</button>
      <button onClick={() => snooze(el.id, 'tomorrow')}>{t('Tomorrow')}</button>
      {onOpen && <button onClick={onOpen}>{t('Open')}</button>}
      {onDismiss && <button onClick={onDismiss}>{t('Dismiss')}</button>}
    </div>
  );
}

function when(r: Row) {
  const c = r.el.content;
  const s = r.state;
  const text =
    s.kind === 'due'
      ? t('Due {time}', { time: formatWhen(s.occurrence, c.tz) })
      : s.kind === 'snoozed'
        ? t('Snoozed until {time}', { time: formatWhen(s.at, c.tz) })
        : formatWhen(s.at!, c.tz);
  return [text, c.repeat !== 'none' && t(REPEAT_LABELS[c.repeat]), boardTitle(r.el)].filter(Boolean).join(' · ');
}

export function ReminderBell() {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { due, upcoming } = useReminders(now);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const go = (el: ElementOf<'reminder'>) => {
    setOpen(false);
    goToCard(el);
  };
  // No reminders anywhere: no bell, so the top bar keeps its room.
  if (!due.length && !upcoming.length && !open) return null;
  return (
    <div className="menu-anchor rem-bell" ref={ref}>
      <button className={`icon-btn ${due.length ? 'ringing' : ''}`} onClick={() => setOpen((o) => !o)} title={t('Reminders')} aria-label={t('Reminders')} aria-expanded={open}>
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={BELL} />
        </svg>
        {due.length > 0 && <span className="rem-badge">{due.length}</span>}
      </button>
      {open && (
        <div className="rem-panel" role="dialog" aria-label={t('Reminders')}>
          <div className="rem-panel-head">{t('Reminders')}</div>
          {!due.length && !upcoming.length && <p className="rem-empty">{t('No reminders yet. Drag Reminder from the toolbar onto a board.')}</p>}
          {due.length > 0 && <div className="rem-section">{t('Due now')}</div>}
          {due.map((r) => (
            <div key={r.el.id} className="rem-row due" data-reminder={r.el.id}>
              <button className="rem-row-main" onClick={() => go(r.el)}>
                <span className="rem-row-title">{r.el.content.title}</span>
                <span className="rem-row-when">{when(r)}</span>
              </button>
              <Actions el={r.el} />
            </div>
          ))}
          {upcoming.length > 0 && <div className="rem-section">{t('Coming up')}</div>}
          {upcoming.slice(0, 12).map((r) => (
            <div key={r.el.id} className="rem-row" data-reminder={r.el.id}>
              <button className="rem-row-main" onClick={() => go(r.el)}>
                <span className="rem-row-title">{r.el.content.title}</span>
                <span className="rem-row-when">{when(r)}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ReminderAlerts() {
  const alerts = useAlerts();
  const elements = useStore((s) => s.elements);
  const now = useNow();
  if (!alerts.length) return null;
  return (
    <div className="rem-alerts" aria-live="assertive">
      {alerts.map((a) => {
        const el = elements[a.id];
        if (el?.type !== 'reminder') return null;
        const state = reminderState(el.content, Math.max(now, Date.now()));
        const soon = a.kind === 'soon';
        const mins = soon && state.at ? Math.max(1, Math.round((state.at - Date.now()) / 60_000)) : 0;
        return (
          <div key={a.id} className={`rem-alert ${soon ? 'soon' : 'due'}`} role="alert" data-alert={a.id}>
            <div className="rem-alert-head">
              <span className="rem-alert-bell">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={BELL} />
                </svg>
              </span>
              <div className="rem-alert-text">
                <div className="rem-alert-kicker">{soon ? t('Coming up in {n} min', { n: mins }) : t('Reminder')}</div>
                <div className="rem-alert-title">{el.content.title}</div>
                <div className="rem-alert-when">{when({ el, state })}</div>
                {el.content.note && <div className="rem-alert-note">{el.content.note}</div>}
              </div>
              <button className="rem-alert-close" onClick={() => dismissAlert(a.id)} title={t('Dismiss')} aria-label={t('Dismiss')}>
                ×
              </button>
            </div>
            {soon ? (
              <div className="rem-actions">
                <button
                  className="primary"
                  onClick={() => {
                    dismissAlert(a.id);
                    goToCard(el);
                  }}
                >
                  {t('Open')}
                </button>
                <button onClick={() => dismissAlert(a.id)}>{t('Dismiss')}</button>
              </div>
            ) : (
                <Actions
                  el={el}
                  onOpen={() => {
                    dismissAlert(a.id);
                    goToCard(el);
                  }}
                  onDismiss={() => dismissAlert(a.id)}
                />
            )}
          </div>
        );
      })}
    </div>
  );
}
