// Locking boards with a PIN: the lock screen, the PIN boxes and the dialogs.
import { useId, useState } from 'react';
import * as api from '../api';
import { t } from '../i18n';
import { lockBoard, lockNow, opened, removeLock, unlockBoard, anyOpen } from '../locks';
import { getState, load, setState, toast, useElement, useStore } from '../store';
import type { ElementOf } from '../types';
import { Dialog } from './MoreModals';
import { SecretInput } from './SecretInput';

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
        <SecretInput label={t("This board's password")} value={code} onChange={setCode} autoFocus={autoFocus} />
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
// The last two first ask who you are, and only then for the new PIN.
function NewPinModal({ id, mode, title }: { id?: string; mode: 'set' | 'change' | 'forgot'; title: string }) {
  const [verified, setVerified] = useState(mode === 'set');
  const [secret, setSecret] = useState(''); // the current PIN, or the account password
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const proof = (value = secret) => (mode === 'change' ? { current: value } : { password: value });
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      if (!verified) setSecret('');
      setError(t(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };
  const verify = (value = secret) =>
    run(async () => {
      await api.postJson('/api/lock-pin-check', proof(value));
      setVerified(true);
    });
  const save = () => {
    if (pin !== again) {
      setAgain('');
      return setError(t("The PINs don't match"));
    }
    void run(async () => {
      if (mode === 'set') await lockBoard(id!, pin);
      else if (mode === 'change') {
        await api.postJson('/api/lock-pin', { ...proof(), next: pin });
        await load();
      } else {
        await api.postJson('/api/lock-pin-reset', { ...proof(), pin, id });
        await opened();
      }
      close();
      if (mode !== 'set') toast('PIN changed');
    });
  };
  const ready = verified ? pin.length === LEN && again.length === LEN : mode === 'change' ? secret.length === LEN : !!secret;
  return (
    <Dialog title={mode === 'set' ? 'Lock board' : !verified ? (mode === 'change' ? 'Change PIN' : 'Forgot PIN?') : 'New PIN'}>
      <form
        className="export-section lock-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) verified ? save() : void verify();
        }}
      >
        <p className="side-sub">
          {mode === 'set'
            ? t('Choose a 6-digit PIN. It opens “{title}” and every other board you lock. Boards lock again after 5 minutes without activity.', { title })
            : verified
              ? t('The new PIN opens all your locked boards.')
              : mode === 'change'
                ? t('First enter the PIN you use now.')
                : t("First enter your account password, to check it's you.")}
        </p>
        {verified ? (
          <>
            <PinInput label={t('New PIN')} value={pin} onChange={setPin} onDone={focusNextPin} autoFocus />
            <PinInput label={t('New PIN again')} value={again} onChange={setAgain} />
          </>
        ) : mode === 'change' ? (
          <PinInput label={t('Current PIN')} value={secret} onChange={setSecret} onDone={(v) => void verify(v)} autoFocus disabled={busy} />
        ) : (
          <SecretInput label={t('Account password')} value={secret} onChange={setSecret} autoFocus />
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={!ready || busy}>
          {mode === 'set' ? t('Lock board') : verified ? t('Save') : t('Continue')}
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
