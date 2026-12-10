// Locked boards: locking by itself after a while without activity, "Lock now",
// and keeping every open tab of this browser in step. The server decides who
// may see what (server/boards.mjs); this side clears the screen in time.
import * as api from './api';
import { forgetCopied } from './actions';
import { getState, hideLockedBoards, load, saveNow, setState, setUnsavedHandler, toast } from './store';
import { finishRecording, isPlaying, recordingId, stopPlaying } from './voice';
import type { El } from './types';

export const IDLE_MS = 5 * 60_000;
const TOUCH_MS = 60_000;

const isOpenLock = (el: El) => el.type === 'board' && !!el.content.protected && !!el.content.unlocked;
export const anyOpen = (elements = getState().elements) => Object.values(elements).some(isOpenLock);

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('cn:locks');
const tell = (type: 'lock' | 'unlock' | 'active') => channel?.postMessage({ type, user: getState().user?.id });

let lastActive = Date.now();
let lastTouch = 0;
let lastTold = 0;
let locking: Promise<void> | null = null;
// "Lock now" while the server can't be reached: told again until it knows.
let owed = false;

// Ends whatever is open (an editor, a drawing, a recording) so it is saved, then hides the locked boards.
async function closeAndHide() {
  if (recordingId()) await finishRecording(8000);
  stopPlaying();
  (document.activeElement as HTMLElement | null)?.blur?.();
  setState({ editingId: null, modal: null, captionEditId: null, selection: [], panel: null, presenting: false, tool: null });
  await new Promise((r) => setTimeout(r, 30));
  await saveNow(2000);
  forgetCopied(hideLockedBoards());
}

export function lockNow({ auto = false, local = false } = {}): Promise<void> {
  locking ??= (async () => {
    try {
      if (!local) tell('lock');
      await closeAndHide();
      if (!local) {
        owed = true;
        await tellServer();
        toast(auto ? 'Boards locked: no activity for 5 minutes' : 'Boards locked');
      }
    } finally {
      locking = null;
    }
  })();
  return locking;
}

async function tellServer() {
  try {
    await api.postJson('/api/boards-lock', {});
    owed = false;
  } catch {}
}

// Locks a board with the account's PIN (`pin` sets it, the first time).
export async function lockBoard(id: string, pin?: string) {
  await saveNow();
  await api.postJson('/api/board-lock', { id, pin });
  const el = getState().elements[id];
  if (el?.type === 'board') setState({ lockPin: true, elements: { ...getState().elements, [id]: { ...el, content: { ...el.content, protected: true, unlocked: true, lock: 'pin' } } } });
  tell('lock');
  await closeAndHide();
  await load();
  toast('Board locked');
}

export async function unlockBoard(id: string, code: string) {
  await saveNow();
  await api.postJson('/api/board-unlock', { id, code });
  await opened();
}

// After the server opened the boards for this browser.
export async function opened() {
  owed = false;
  lastActive = lastTouch = Date.now();
  await load();
  tell('unlock');
}

export async function removeLock(id: string, code: string) {
  await saveNow();
  await api.postJson('/api/board-unlock-remove', { id, code });
  await load();
  tell('unlock');
}

// Copies of a locked board are locked too.
export async function lockCopies(ids: string[]) {
  if (!getState().lockPin) return;
  await saveNow();
  for (const id of ids) if (getState().elements[id]) await api.postJson('/api/board-lock', { id, keepOpen: true }).catch(() => toast("The copy couldn't be locked"));
  await load();
}

async function touch() {
  lastTouch = Date.now();
  try {
    const { unlocked } = await api.postJson<{ unlocked: boolean }>('/api/boards-touch', {});
    if (!unlocked && anyOpen() && !locking) {
      await lockNow({ local: true });
      await load();
    }
  } catch {}
}

const mediaPlaying = () => isPlaying() || [...document.querySelectorAll<HTMLMediaElement>('audio, video')].some((m) => !m.paused && !m.ended);

function check() {
  if (owed && !locking) void tellServer();
  if (locking || getState().readOnly || !anyOpen()) return;
  const now = Date.now();
  if (recordingId() || api.uploading() || mediaPlaying()) onActivity();
  else if (now - lastActive >= IDLE_MS) return void lockNow({ auto: true });
  if (lastActive > lastTouch && now - lastTouch >= TOUCH_MS) void touch();
}

function onActivity() {
  const now = Date.now();
  // The first move after the computer slept comes too late: lock instead of carrying on.
  if (now - lastActive >= IDLE_MS && anyOpen() && !recordingId() && !api.uploading() && !mediaPlaying()) return check();
  lastActive = now;
  if (now - lastTold > 5000) {
    lastTold = now;
    tell('active');
  }
}

export function startLockTimer() {
  const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
  for (const e of events) window.addEventListener(e, onActivity, { capture: true, passive: true });
  document.addEventListener('visibilitychange', check);
  const timer = setInterval(check, 1000);
  setUnsavedHandler(() => {
    // The server had locked already: hide, and keep the last edits until the board is unlocked.
    void lockNow({ local: true }).then(load);
    toast('This board is locked. Unlock it to save your last changes.');
  });
  if (channel)
    channel.onmessage = ({ data }) => {
      if (data?.user !== getState().user?.id || !getState().loaded) return;
      if (data.type === 'active') lastActive = Date.now();
      // Reads the server's answer afterwards: the other tab may have locked a board this one didn't know was locked.
      else if (data.type === 'lock') void lockNow({ local: true }).then(() => setTimeout(() => void load(), 1500));
      else if (data.type === 'unlock') {
        lastActive = Date.now();
        void load();
      }
    };
  return () => {
    for (const e of events) window.removeEventListener(e, onActivity, { capture: true });
    document.removeEventListener('visibilitychange', check);
    clearInterval(timer);
  };
}
