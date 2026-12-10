// Locking boards with a PIN: the lock screen, the PIN boxes and the dialogs.
import { useId, useState } from 'react';
import * as api from '../api';
import { t } from '../i18n';
import { lockBoard, lockNow, opened, removeLock, unlockBoard, anyOpen } from '../locks';
import { getState, load, setState, toast, useElement, useStore } from '../store';
import type { ElementOf } from '../types';
import { Dialog } from './MoreModals';

const LEN = 6;
const close = () => setState({ modal: null });

// Six boxes over one real input, so typing, pasting, phones' number pads and
// screen readers all work. Not a password field: browsers would offer to save it.
export function PinInput({ value, onChange, onDone, label, autoFocus, disabled }: { value: string; onChange: (v: string) => void; onDone?: (v: string) => void; label: string; autoFocus?: boolean; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="pin-field">
      <label htmlFor={id}>{label}</label>
      <div className="pin-boxes">
        <input
          id={id}
          className="pin-input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          autoFocus={autoFocus}
          readOnly={disabled}
          value={value}
          onChange={(e) => {
            const next = e.target.value.replace(/\D/g, '').slice(0, LEN);
            onChange(next);
            if (next.length === LEN && next !== value) onDone?.(next);
          }}
          onKeyDown={(e) => e.key === 'Enter' && value.length === LEN && onDone?.(value)}
        />
        {Array.from({ length: LEN }, (_, i) => (
          <span key={i} aria-hidden className={`pin-box ${i < value.length ? 'full' : ''} ${i === value.length ? 'next' : ''}`} />
        ))}
      </div>
    </div>
  );
}

// Asks for whatever opens this board (the PIN, or its own older password) and runs `action` with it.
function CodeForm({ id, action, button, autoFocus }: { id: string; action: (code: string) => Promise<void>; button: string; autoFocus: boolean }) {
  const board = useElement(id) as ElementOf<'board'> | undefined;
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pin = board?.content.lock !== 'password';
  const submit = async (value: string) => {
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    try {
      await action(value);
    } catch (err) {
      setCode('');
      setError(t(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="lock-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(code);
      }}
    >
      {pin ? (
        <PinInput label={t('Enter your 6-digit PIN')} value={code} onChange={setCode} onDone={(v) => void submit(v)} autoFocus={autoFocus} disabled={busy} />
      ) : (
        <input type="password" autoComplete="off" autoFocus={autoFocus} placeholder={t("This board's password")} value={code} onChange={(e) => setCode(e.target.value)} />
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button className="primary" type="submit" disabled={busy || (pin ? code.length !== LEN : !code)}>
        {button}
      </button>
      <button className="link-btn" type="button" onClick={() => setState({ modal: { kind: 'boardLock', id, mode: 'forgot' } })}>
        {pin ? t('Forgot PIN?') : t('Forgot password?')}
      </button>
    </form>
  );
}

// Covers a locked board in its pane.
export function LockScreen({ id, active }: { id: string; active: boolean }) {
  const title = useStore((s) => (s.elements[id]?.type === 'board' ? (s.elements[id] as ElementOf<'board'>).content.title : ''));
  return (
    <div className="lock-screen" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div className="lock-icon" aria-hidden>
        🔒
      </div>
      <h2>{t('“{title}” is locked', { title: title || t('This board') })}</h2>
      <CodeForm id={id} button={t('Unlock')} autoFocus={active} action={(code) => unlockBoard(id, code)} />
    </div>
  );
}

export function BoardLockModal({ id, mode }: { id?: string; mode: 'set' | 'unlock' | 'remove' | 'change' | 'forgot' }) {
  const board = useElement(id) as ElementOf<'board'> | undefined;
  const title = board?.content.title || t('This board');
  if (mode === 'unlock' || mode === 'remove') {
    if (!id) return null;
    return (
      <Dialog title={mode === 'unlock' ? 'Unlock board' : 'Remove lock'}>
        <div className="export-section">
          {mode === 'remove' && <p className="side-sub">{t('“{title}” will open without a code from now on.', { title })}</p>}
          <CodeForm
            id={id}
            autoFocus
            button={mode === 'unlock' ? t('Unlock') : t('Remove lock')}
            action={async (code) => {
              await (mode === 'unlock' ? unlockBoard(id, code) : removeLock(id, code));
              close();
              toast(mode === 'unlock' ? 'Board unlocked' : 'Lock removed');
            }}
          />
        </div>
      </Dialog>
    );
  }
  return <NewPinModal id={id} mode={mode} title={title} />;
}

// Six digits typed: on to the next PIN in the dialog, if it is still empty.
function focusNextPin() {
  const pins = [...document.querySelectorAll<HTMLInputElement>('.dialog .pin-input')];
  const next = pins[pins.indexOf(document.activeElement as HTMLInputElement) + 1];
  if (next && !next.value) next.focus();
}

// Choosing a PIN: the first lock, changing it, or a new one after forgetting it.
function NewPinModal({ id, mode, title }: { id?: string; mode: 'set' | 'change' | 'forgot'; title: string }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = pin.length === LEN && again.length === LEN && (mode !== 'change' || current.length === LEN) && (mode !== 'forgot' || !!password);
  const submit = async () => {
    if (!ready || busy) return;
    if (pin !== again) return setError(t("The PINs don't match"));
    setBusy(true);
    setError(null);
    try {
      if (mode === 'set') await lockBoard(id!, pin);
      else if (mode === 'change') await api.postJson('/api/lock-pin', { current, next: pin });
      else {
        await api.postJson('/api/lock-pin-reset', { password, pin, id });
        await opened();
      }
      close();
      if (mode !== 'set') toast('PIN changed');
      if (getState().loaded && mode === 'change') await load();
    } catch (err) {
      setError(t(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={mode === 'set' ? 'Lock board' : mode === 'change' ? 'Change PIN' : 'New PIN'}>
      <form
        className="export-section lock-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="side-sub">
          {mode === 'set'
            ? t('Choose a 6-digit PIN. It opens “{title}” and every other board you lock. Boards lock again after 5 minutes without activity.', { title })
            : mode === 'change'
              ? t('The new PIN opens all your locked boards.')
              : t('Enter your account password, then choose a new PIN for all your locked boards.')}
        </p>
        {mode === 'change' && <PinInput label={t('Current PIN')} value={current} onChange={setCurrent} onDone={focusNextPin} autoFocus />}
        {mode === 'forgot' && <input type="password" autoComplete="off" autoFocus placeholder={t('Account password')} value={password} onChange={(e) => setPassword(e.target.value)} />}
        <PinInput label={t('New PIN')} value={pin} onChange={setPin} onDone={focusNextPin} autoFocus={mode === 'set'} />
        <PinInput label={t('New PIN again')} value={again} onChange={setAgain} />
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={!ready || busy}>
          {mode === 'set' ? t('Lock board') : t('Save')}
        </button>
      </form>
    </Dialog>
  );
}

// In the top bar while a locked board is open in this browser.
export function LockNowButton() {
  const open = useStore((s) => anyOpen(s.elements));
  if (!open) return null;
  return (
    <button className="icon-btn lock-now-btn" onClick={() => void lockNow()} title={t('Lock now (Ctrl Shift L)')} aria-label={t('Lock now (Ctrl Shift L)')}>
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
      </svg>
    </button>
  );
}

// "Lock Board" in the menus: asks for a PIN only the first time.
export function startLocking(id: string) {
  if (!getState().lockPin) return setState({ modal: { kind: 'boardLock', id, mode: 'set' } });
  void lockBoard(id).catch((err) => toast(err instanceof Error ? err.message : String(err)));
}
