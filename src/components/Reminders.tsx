// The bell in the top bar (every reminder that is due or coming up, on any
// board) and the pop-overs that appear when one is about to come or is due.
import { useEffect, useRef, useState } from 'react';
import { parseAt, reminderOf, reminderState, zonedEpoch } from '../../shared/recur.mjs';
import { t } from '../i18n';
import { setState, useStore } from '../store';
import { ROOT_ID, type El, type ReminderContent } from '../types';
import { boardTitle, cardPicture, dismissAlert, formatWhen, goToCard, markDone, quickAt, reminderTitle, removeCardReminder, REPEAT_LABELS, setCardReminder, snooze, useAlerts, useNow, zone } from '../reminders';
import { TYPE_LABEL } from './Panels';
import { Dialog } from './MoreModals';

const BELL = 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0';

type Row = { el: El; r: ReminderContent; state: ReturnType<typeof reminderState> };

function useReminders(now: number) {
  const elements = useStore((s) => s.elements);
  const rows: Row[] = [];
  for (const el of Object.values(elements)) {
    const r = reminderOf(el) as ReminderContent | null;
    if (!r || (el.type === 'reminder' && !r.title)) continue;
    rows.push({ el, r, state: reminderState(r, now) });
  }
  const due = rows.filter((r) => r.state.kind === 'due').sort((a, b) => a.state.at! - b.state.at!);
  const upcoming = rows.filter((r) => r.state.kind !== 'due' && r.state.at !== null).sort((a, b) => a.state.at! - b.state.at!);
  return { due, upcoming };
}

function Actions({ el, onOpen, onDismiss }: { el: El; onOpen?: () => void; onDismiss?: () => void }) {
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

// A small picture of the card (or its kind), so you see what the reminder is about.
function Thumb({ el }: { el: El }) {
  const pic = cardPicture(el);
  if (el.type === 'reminder') return null;
  return pic ? <img className="rem-thumb" src={pic} alt="" /> : <span className="rem-thumb kind">{t(TYPE_LABEL[el.type])}</span>;
}

function when(r: Row) {
  const c = r.r;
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
  const go = (el: El) => {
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
                <Thumb el={r.el} />
                <span className="rem-row-text">
                  <span className="rem-row-title">{reminderTitle(r.el, r.r)}</span>
                  <span className="rem-row-when">{when(r)}</span>
                </span>
              </button>
              <Actions el={r.el} />
            </div>
          ))}
          {upcoming.length > 0 && <div className="rem-section">{t('Coming up')}</div>}
          {upcoming.slice(0, 12).map((r) => (
            <div key={r.el.id} className="rem-row" data-reminder={r.el.id}>
              <button className="rem-row-main" onClick={() => go(r.el)}>
                <Thumb el={r.el} />
                <span className="rem-row-text">
                  <span className="rem-row-title">{reminderTitle(r.el, r.r)}</span>
                  <span className="rem-row-when">{when(r)}</span>
                </span>
              </button>
            </div>
          ))}
          <PhoneFooter onOpen={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

// Where phone alerts go, and a way to change it.
function PhoneFooter({ onOpen }: { onOpen: () => void }) {
  const topic = useStore((s) => {
    const root = s.elements[ROOT_ID];
    return root?.type === 'board' ? (root.content.notify?.topic ?? '') : '';
  });
  return (
    <div className="rem-phone">
      <span>{topic ? t('Phone alerts: {topic}', { topic }) : t('Phone alerts are off')}</span>
      <button
        onClick={() => {
          onOpen();
          setState({ modal: { kind: 'phoneSetup' } });
        }}
      >
        {topic ? t('Change') : t('Set up')}
      </button>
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
        const r = reminderOf(el) as ReminderContent | null;
        if (!el || !r) return null;
        const state = reminderState(r, Math.max(now, Date.now()));
        const pic = cardPicture(el);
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
                <div className="rem-alert-title">{reminderTitle(el, r)}</div>
                <div className="rem-alert-when">{when({ el, r, state })}</div>
                {r.note && <div className="rem-alert-note">{r.note}</div>}
              </div>
              <button className="rem-alert-close" onClick={() => dismissAlert(a.id)} title={t('Dismiss')} aria-label={t('Dismiss')}>
                ×
              </button>
            </div>
            {pic && (
              <button className="rem-alert-pic" onClick={() => goToCard(el)} title={t('Open')}>
                <img src={pic} alt="" />
              </button>
            )}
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

// Right-click → Remind Me → Custom…: the time, repeat and a note for any card.
export function RemindModal({ id }: { id: string }) {
  const el = useStore((s) => s.elements[id]);
  const existing = el && el.type !== 'reminder' ? el.remind : null;
  const [title, setTitle] = useState(existing?.title ?? '');
  const [at, setAt] = useState(existing?.at ?? quickAt('tomorrow'));
  const [repeat, setRepeat] = useState<ReminderContent['repeat']>(existing?.repeat ?? 'none');
  const [note, setNote] = useState(existing?.note ?? '');
  const close = () => setState({ modal: null });
  if (!el || el.type === 'reminder') return null;
  const tz = existing?.tz ?? zone();
  const p = parseAt(at);
  const past = repeat === 'none' && p && zonedEpoch(p.y, p.m, p.d, p.h, p.mi, tz) < Date.now();
  const save = () => {
    if (!p) return;
    close();
    setCardReminder(id, { title, at, repeat, note, tz: existing && existing.at === at ? tz : zone() });
  };
  const name = reminderTitle(el, { title: '', at, tz, repeat });
  return (
    <Dialog title="Remind Me">
      <div className="remind-modal">
        <div className="remind-target">
          <Thumb el={el} />
          <span>{name}</span>
        </div>
        <div className="reminder-form" onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA' && save()}>
          <input className="reminder-title-input" placeholder={t('What to do (optional)')} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />
          <div className="reminder-fields">
            <input type="datetime-local" aria-label={t('When')} value={at} onChange={(e) => e.target.value && setAt(e.target.value)} />
            <select aria-label={t('Repeat')} value={repeat} onChange={(e) => setRepeat(e.target.value as ReminderContent['repeat'])}>
              {(Object.keys(REPEAT_LABELS) as ReminderContent['repeat'][]).map((k) => (
                <option key={k} value={k}>
                  {t(REPEAT_LABELS[k])}
                </option>
              ))}
            </select>
          </div>
          {past && <p className="reminder-warn">{t('That time has passed: it will ring right away.')}</p>}
          <textarea placeholder={t('Details (optional)')} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="reminder-actions">
            {existing && (
              <button
                className="danger-text"
                onClick={() => {
                  removeCardReminder(id);
                  close();
                }}
              >
                {t('Remove Reminder')}
              </button>
            )}
            <span style={{ flex: 1 }} />
            <button onClick={close}>{t('Cancel')}</button>
            <button className="primary" onClick={save} disabled={!p}>
              {t('Save')}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// The bell on a card that carries a reminder: its time, red when due.
export function RemindBadge({ el }: { el: El }) {
  const now = useNow();
  const readOnly = useStore((s) => s.readOnly);
  if (el.type === 'reminder' || !el.remind || readOnly) return null;
  const r = el.remind;
  const s = reminderState(r, Math.max(now, Date.now()));
  const done = s.kind === 'next' && s.at === null;
  const label = s.kind === 'due' ? t('Due') : done ? t('Done') : s.at ? formatWhen(s.at, r.tz) : '';
  return (
    <button
      data-nodrag
      className={`remind-badge ${s.kind}${done ? ' done' : ''}`}
      title={[reminderTitle(el, r), label].filter(Boolean).join(' · ')}
      onClick={(e) => {
        e.stopPropagation();
        setState({ modal: { kind: 'remind', id: el.id } });
      }}
    >
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={BELL} />
      </svg>
      <span>{label}</span>
    </button>
  );
}
