import { useSyncExternalStore } from 'react';
import * as api from './api';
import { t } from './i18n';
import { DEFAULT_WIDTH, ROOT_ID, type El, type ElementOf, type ElementType, type ContentByType } from './types';

export type SaveStatus = 'saved' | 'saving' | 'error';
export type Panel = null | 'search' | 'trash' | 'shortcuts' | 'inbox' | 'quick' | 'export' | 'templates' | 'settings';
export type Modal =
  | { kind: 'draw'; id: string }
  | { kind: 'document'; id: string }
  | { kind: 'labels'; ids: string[] }
  | { kind: 'icon'; id: string }
  | { kind: 'boardLink'; onPick: (boardId: string, title: string) => void }
  | { kind: 'crop'; id: string }
  | { kind: 'fileInfo'; id: string }
  | { kind: 'imageSearch'; at?: { x: number; y: number; columnId?: string | null; index?: number } }
  | { kind: 'aiIdeas'; at?: { x: number; y: number } }
  | { kind: 'boardLock'; id?: string; mode: 'set' | 'unlock' | 'remove' | 'change' | 'forgot' }
  | { kind: 'account' }
  | { kind: 'remind'; id: string }
  | { kind: 'phoneSetup' };
export type Theme = 'system' | 'light' | 'dark';

export interface State {
  elements: Record<string, El>;
  loaded: boolean;
  loadError: string | null;
  boardId: string;
  selection: string[];
  editingId: string | null;
  saveStatus: SaveStatus;
  tool: 'line' | null;
  // Move mode (the hand): dragging anywhere only moves the view; cards can't be changed.
  hand: boolean;
  panel: Panel;
  theme: Theme;
  canUndo: boolean;
  canRedo: boolean;
  // Asks the canvas to centre on an element once (e.g. from search).
  focusRequest: { id: string; nonce: number } | null;
  toast: { text: string; nonce: number } | null;
  modal: Modal | null;
  captionEditId: string | null;
  presenting: boolean;
  authEnabled: boolean;
  user: api.User | null;
  storage: api.Storage | null;
  // Whether the account has a PIN for locked boards.
  lockPin: boolean;
  // Viewing a published board: nothing can be changed or saved.
  readOnly: boolean;
  publicRoot: string | null;
  // Split view: every pane shows a board (or the board picker while boardId is null).
  // boardId above is always the active pane's board, so every action works on it.
  panes: Pane[];
  activePane: string;
  maxPane: string | null;
}

export interface Pane {
  id: string;
  boardId: string | null;
}

type Patch = Partial<Omit<El, 'content'>> & { content?: Partial<El['content']> };

interface HistoryEntry {
  before: Record<string, El | null>;
  after: Record<string, El | null>;
  key?: string;
  at: number;
}

function readTheme(): Theme {
  try {
    const t = localStorage.getItem('cn:theme');
    if (t === 'light' || t === 'dark' || t === 'system') return t;
  } catch {}
  return 'system';
}

function readHand(): boolean {
  try {
    return localStorage.getItem('cn:hand') === '1';
  } catch {
    return false;
  }
}

// "#/b/<board>/c/<card>" opens a board at one card (links from notifications and calendars).
function cardFromHash(): string | null {
  return location.hash.match(/^#\/b\/[\w-]+\/c\/([\w-]+)/)?.[1] ?? null;
}

function boardFromHash(): string {
  const m = location.hash.match(/^#\/b\/([\w-]+)/);
  return m ? m[1] : ROOT_ID;
}

let state: State = {
  elements: {},
  loaded: false,
  loadError: null,
  boardId: boardFromHash(),
  selection: [],
  editingId: null,
  saveStatus: 'saved',
  tool: null,
  hand: readHand(),
  panel: null,
  theme: readTheme(),
  canUndo: false,
  canRedo: false,
  focusRequest: cardFromHash() ? { id: cardFromHash()!, nonce: 1 } : null,
  toast: null,
  modal: null,
  captionEditId: null,
  presenting: false,
  authEnabled: false,
  user: null,
  storage: null,
  lockPin: false,
  readOnly: false,
  publicRoot: null,
  panes: [{ id: 'main', boardId: boardFromHash() }],
  activePane: 'main',
  maxPane: null,
};

const listeners = new Set<() => void>();

export function getState(): State {
  return state;
}

export function setState(partial: Partial<State>) {
  // Selecting one card of a group selects the whole group.
  if (partial.selection) partial = { ...partial, selection: withGroups(partial.selection, partial.elements ?? state.elements) };
  // Opening a board opens it in the active pane.
  if (partial.boardId && !partial.panes) {
    const active = partial.activePane ?? state.activePane;
    if (state.panes.find((p) => p.id === active)?.boardId !== partial.boardId)
      partial = { ...partial, panes: state.panes.map((p) => (p.id === active ? { ...p, boardId: partial.boardId! } : p)) };
  }
  const panesChanged = (partial.panes && partial.panes !== state.panes) || (partial.activePane && partial.activePane !== state.activePane) || ('maxPane' in partial && partial.maxPane !== state.maxPane);
  state = { ...state, ...partial };
  if (panesChanged) savePanes();
  listeners.forEach((l) => l());
}

// Ctrl-click: just this card, even inside a group.
export function selectExactly(ids: string[]) {
  state = { ...state, selection: ids, editingId: null };
  listeners.forEach((l) => l());
}

export function withGroups(ids: string[], elements = state.elements): string[] {
  const groups = new Set(ids.map((id) => elements[id]?.groupId).filter(Boolean));
  if (!groups.size) return ids;
  const out = new Set(ids);
  for (const el of Object.values(elements)) if (el.groupId && groups.has(el.groupId) && el.section === 'canvas' && !el.columnId) out.add(el.id);
  return out.size === ids.length ? ids : [...out];
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const subscribeState = subscribe;

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export function useElement(id: string | null | undefined): El | undefined {
  return useStore((s) => (id ? s.elements[id] : undefined));
}

// ---------------------------------------------------------------- ids & time

export function uid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

// ---------------------------------------------------------------- sync

const dirty = new Map<string, 'put' | 'del'>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

function scheduleFlush(delay = 500) {
  if (state.readOnly) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, delay);
  if (state.saveStatus !== 'saving') setState({ saveStatus: 'saving' });
}

function pendingOps(): api.Op[] {
  return [...dirty].map(([id, kind]) =>
    kind === 'del' || !state.elements[id] ? { op: 'del', id } : { op: 'put', el: state.elements[id] },
  );
}

async function flush() {
  flushTimer = null;
  if (flushing) return scheduleFlush(300);
  if (dirty.size === 0) return setState({ saveStatus: 'saved' });
  const ops = pendingOps();
  const sent = new Map(dirty);
  dirty.clear();
  flushing = true;
  try {
    const refused = new Set(await api.applyOps(ops));
    for (const op of ops) if (op.op === 'put' && refused.has(op.el.id)) held.set(op.el.id, op.el);
    if (refused.size) onRefused();
    setState({ saveStatus: dirty.size ? 'saving' : 'saved' });
  } catch {
    // Put back whatever was not superseded by newer edits, then retry. (Cards hidden by a lock meanwhile wait for the unlock.)
    for (const op of ops) {
      const id = op.op === 'put' ? op.el.id : op.id;
      if (dirty.has(id)) continue;
      if (op.op === 'put' && !state.elements[id]) held.set(id, op.el);
      else dirty.set(id, sent.get(id)!);
    }
    setState({ saveStatus: 'error' });
    flushTimer = setTimeout(flush, 3000);
  } finally {
    flushing = false;
  }
  if (dirty.size && !flushTimer) scheduleFlush(300);
}

// Sends what's waiting to be saved; false when it couldn't be within the time.
export async function saveNow(timeout = 4000): Promise<boolean> {
  const end = Date.now() + timeout;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  while ((dirty.size || flushing) && Date.now() < end) {
    if (flushing) {
      await pause(30);
      continue;
    }
    if (flushTimer) clearTimeout(flushTimer);
    await Promise.race([flush(), pause(end - Date.now())]);
    if (state.saveStatus === 'error') return false;
  }
  return !dirty.size && !flushing;
}

// ---------------------------------------------------------------- locked boards

// Edits inside a board that locked before they were saved. They wait here, off
// the screen, and are saved once the board is unlocked.
const held = new Map<string, El | null>();
let onRefused = () => {};
export const setUnsavedHandler = (fn: () => void) => (onRefused = fn);

// Where each pane was inside a locked board, to go back there after unlocking.
const returnTo = new Map<string, { lock: string; boardId: string }>();

export function isClosedBoard(id: string | null | undefined, elements = state.elements): boolean {
  const b = id ? elements[id] : undefined;
  return b?.type === 'board' && !!b.content.protected && !b.content.unlocked;
}

// Takes everything inside locked boards out of memory: cards, undo steps, unsaved edits (held back).
export function hideLockedBoards(): Set<string> {
  const elements = { ...state.elements };
  const hidden = new Set<string>();
  const lockOf = new Map<string, string>();
  const roots = Object.values(elements).filter((el) => el.type === 'board' && el.content.protected);
  for (const el of roots) {
    elements[el.id] = { ...el, content: { ...el.content, unlocked: false } } as El;
    for (const id of dependents(el.id)) {
      hidden.add(id);
      lockOf.set(id, el.id);
    }
  }
  if (!roots.length) return hidden;
  for (const id of hidden) {
    if (dirty.has(id)) {
      held.set(id, elements[id] ?? null);
      dirty.delete(id);
    }
    delete elements[id];
  }
  const outermost = (id: string) => {
    let lock = lockOf.get(id)!;
    while (lockOf.has(lock)) lock = lockOf.get(lock)!;
    return lock;
  };
  const panes = state.panes.map((p) => {
    if (!p.boardId || !hidden.has(p.boardId)) return p;
    const lock = outermost(p.boardId);
    returnTo.set(p.id, { lock, boardId: p.boardId });
    return { ...p, boardId: lock };
  });
  const touches = (side: HistoryEntry['before']) => Object.entries(side).some(([id, el]) => hidden.has(id) || (el && (hidden.has(el.parentId) || isClosedBoard(el.parentId, elements))));
  for (const stack of [undoStack, redoStack]) stack.splice(0, stack.length, ...stack.filter((e) => !touches(e.before) && !touches(e.after)));
  const boardId = panes.find((p) => p.id === state.activePane)?.boardId ?? state.boardId;
  setState({ elements, panes, boardId, selection: [], editingId: null, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  syncHash();
  return hidden;
}

// After loading: edits not saved yet stay, and held ones return once their board is open.
function keepUnsaved(map: Record<string, El>) {
  for (const [id, kind] of dirty) {
    if (kind === 'del') delete map[id];
    else if (state.elements[id]) map[id] = state.elements[id];
  }
  for (let again = true; again; ) {
    again = false;
    for (const [id, el] of held) {
      const open = el ? (el.parentId in map || el.parentId === ROOT_ID) && !isClosedBoard(el.parentId, map) : id in map;
      if (!open) continue;
      held.delete(id);
      if (el) map[id] = el;
      else delete map[id];
      dirty.set(id, el ? 'put' : 'del');
      again = true;
    }
  }
  if (dirty.size) scheduleFlush();
}

function goBackInside() {
  if (!returnTo.size) return;
  let panes = state.panes;
  for (const [id, { lock, boardId }] of returnTo) {
    if (isClosedBoard(lock)) continue;
    returnTo.delete(id);
    if (state.elements[boardId]) panes = panes.map((p) => (p.id === id && p.boardId === lock ? { ...p, boardId } : p));
  }
  if (panes === state.panes) return;
  setState({ panes, boardId: panes.find((p) => p.id === state.activePane)?.boardId ?? state.boardId });
  syncHash();
}

window.addEventListener('beforeunload', (e) => {
  if (held.size) e.preventDefault();
  if (dirty.size === 0) return;
  const ok = navigator.sendBeacon('/api/ops', new Blob([JSON.stringify({ ops: pendingOps() })], { type: 'application/json' }));
  if (ok) dirty.clear();
  else e.preventDefault();
});

export async function load() {
  try {
    if (state.loaded) await saveNow();
    const { elements, auth, user, storage, lockPin } = await api.fetchState();
    const map: Record<string, El> = {};
    for (const el of elements) map[el.id] = el;
    keepUnsaved(map);
    setState({ elements: map, loaded: true, loadError: null, authEnabled: auth, user, storage, lockPin });
    // Only once: after that this tab's own layout is the right one, not another tab's.
    if (!panesRestored) restorePanes();
    goBackInside();
    if (state.boardId !== ROOT_ID && !map[state.boardId]) navigate(ROOT_ID);
  } catch (err) {
    if (!state.loaded) setState({ loadError: err instanceof Error ? err.message : String(err) });
    else toast("Couldn't reach the Canvas Notes server");
  }
}

// A published board opened through its read-only link (/p/<token>).
export async function loadPublic(token: string) {
  try {
    const { board, elements } = await api.fetchPublic(token);
    const map: Record<string, El> = {};
    for (const el of elements) map[el.id] = el;
    const fromHash = boardFromHash();
    setState({
      elements: map,
      loaded: true,
      loadError: null,
      readOnly: true,
      publicRoot: board,
      boardId: map[fromHash] ? fromHash : board,
    });
  } catch (err) {
    setState({ loadError: err instanceof Error ? err.message : String(err) });
  }
}

// ---------------------------------------------------------------- mutations & history

const undoStack: HistoryEntry[] = [];
const redoStack: HistoryEntry[] = [];
const COALESCE_MS = 1500;

function writeElements(changes: Record<string, El | null>) {
  const next = { ...state.elements };
  for (const [id, el] of Object.entries(changes)) {
    if (el) {
      next[id] = el;
      dirty.set(id, 'put');
    } else {
      delete next[id];
      dirty.set(id, 'del');
    }
  }
  return next;
}

export interface CommitOptions {
  history?: boolean;
  // Consecutive commits with the same key (e.g. typing in one note) merge into one undo step.
  coalesce?: string;
}

// Applies element changes (null deletes) as one undoable step.
export function commit(changes: Record<string, El | null>, opts: CommitOptions = {}) {
  if (state.readOnly) return;
  // Locked means nothing goes in, and the board itself can't be deleted for good.
  for (const [id, el] of Object.entries(changes)) {
    if (!isClosedBoard(el ? el.parentId : id)) continue;
    toast('This board is locked. Unlock it first.');
    return;
  }
  changes = withSyncedCopies(changes);
  const ids = Object.keys(changes);
  if (ids.length === 0) return;
  const now = Date.now();
  if (opts.history !== false) {
    const before: Record<string, El | null> = {};
    for (const id of ids) before[id] = state.elements[id] ?? null;
    const last = undoStack[undoStack.length - 1];
    if (opts.coalesce && last && last.key === opts.coalesce && now - last.at < COALESCE_MS) {
      for (const id of ids) if (!(id in last.before)) last.before[id] = before[id];
      Object.assign(last.after, changes);
      last.at = now;
    } else {
      undoStack.push({ before, after: { ...changes }, key: opts.coalesce, at: now });
      if (undoStack.length > 300) undoStack.shift();
    }
    redoStack.length = 0;
  }
  setState({ elements: writeElements(changes), canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  scheduleFlush();
}

// Content edits to a synced copy are applied to every copy sharing its syncId.
function withSyncedCopies(changes: Record<string, El | null>): Record<string, El | null> {
  let out = changes;
  for (const el of Object.values(changes)) {
    if (!el?.syncId) continue;
    const prev = state.elements[el.id];
    if (prev && prev.content === el.content) continue;
    for (const other of Object.values(state.elements)) {
      if (other.syncId !== el.syncId || other.id === el.id || other.id in changes || other.type !== el.type) continue;
      if (out === changes) out = { ...changes };
      out[other.id] = { ...other, content: el.content, updatedAt: el.updatedAt } as El;
    }
  }
  return out;
}

function applyHistory(from: HistoryEntry[], to: HistoryEntry[], side: 'before' | 'after') {
  const entry = from.pop();
  if (!entry) return;
  to.push(entry);
  const changes = entry[side];
  const elements = writeElements(changes);
  const restored = Object.keys(changes).filter((id) => changes[id] && changes[id]!.section === 'canvas');
  setState({
    elements,
    editingId: null,
    selection: restored.filter((id) => elements[id]?.parentId === state.boardId),
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
  });
  scheduleFlush();
}

export const undo = () => applyHistory(undoStack, redoStack, 'before');
export const redo = () => applyHistory(redoStack, undoStack, 'after');

// Completes an element inside the undo/redo steps that mention it, for content
// that arrives after the step was made (a recording that has just been saved).
export function fillHistory(id: string, fill: (el: El) => El) {
  for (const entry of [...undoStack, ...redoStack]) {
    for (const side of [entry.before, entry.after]) if (side[id]) side[id] = fill(side[id]!);
  }
}

export function patchElement(id: string, patch: Patch, opts?: CommitOptions) {
  patchElements({ [id]: patch }, opts);
}

export function patchElements(patches: Record<string, Patch>, opts?: CommitOptions) {
  const changes: Record<string, El> = {};
  const now = Date.now();
  for (const [id, patch] of Object.entries(patches)) {
    const el = state.elements[id];
    if (!el) continue;
    changes[id] = {
      ...el,
      ...patch,
      content: patch.content ? { ...el.content, ...patch.content } : el.content,
      updatedAt: now,
    } as El;
  }
  commit(changes, opts);
}

// ---------------------------------------------------------------- queries

export function maxZ(boardId = state.boardId): number {
  let z = 0;
  for (const el of Object.values(state.elements)) if (el.parentId === boardId && el.z > z) z = el.z;
  return z;
}

export function columnChildren(columnId: string, elements = state.elements): El[] {
  return Object.values(elements)
    .filter((el) => el.columnId === columnId && el.section === 'canvas')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function boardChildren(boardId: string, elements = state.elements): El[] {
  return Object.values(elements).filter((el) => el.parentId === boardId && el.section === 'canvas');
}

// All elements whose existence depends on `id`: board contents (recursively) and column children.
export function dependents(id: string, elements = state.elements): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const current = queue.pop()!;
    for (const el of Object.values(elements)) {
      if (el.parentId === current || el.columnId === current) {
        out.push(el.id);
        queue.push(el.id);
      }
    }
  }
  return out;
}

export function boardPath(boardId: string): { id: string; title: string }[] {
  const path: { id: string; title: string }[] = [];
  let id: string | undefined = boardId;
  const seen = new Set<string>();
  while (id && id !== ROOT_ID && !seen.has(id)) {
    seen.add(id);
    const el: El | undefined = state.elements[id];
    if (!el || el.type !== 'board') break;
    path.unshift({ id, title: el.content.title || 'Untitled board' });
    if (id === state.publicRoot) return path;
    id = el.parentId;
  }
  path.unshift({ id: ROOT_ID, title: t('Home') });
  return path;
}

// ---------------------------------------------------------------- creation

export function defaultContent<T extends ElementType>(type: T): ContentByType[T] {
  const defaults: { [K in ElementType]: ContentByType[K] } = {
    note: { html: '' },
    heading: { text: '', size: 'large' },
    board: { title: '' },
    alias: { boardId: '' },
    column: { title: '' },
    todo: { title: '', items: [{ id: uid(), text: '', done: false }] },
    image: { src: '' },
    link: { url: '' },
    line: { from: { x: 0, y: 0 }, to: { x: 160, y: 0 }, arrow: 'end' },
    swatch: { hex: '#f4c95d' },
    file: { src: '', name: '', size: 0, mime: '' },
    voice: { src: '', name: '', size: 0, mime: '', duration: 0 },
    reminder: { title: '', at: '', tz: '', repeat: 'none' },
    sketch: { strokes: [], ratio: 0.66 },
    table: {
      title: '',
      header: true,
      cells: [
        ['', '', ''],
        ['', '', ''],
        ['', '', ''],
      ],
    },
    document: { title: '', html: '' },
    comment: { comments: [] },
    label: { name: '', color: '#3a8fd9' },
  };
  return defaults[type];
}

export function makeElement<T extends ElementType>(
  type: T,
  init: Partial<Omit<ElementOf<T>, 'content'>> & { content?: Partial<ContentByType[T]> } = {},
): ElementOf<T> {
  const now = Date.now();
  const { content, ...rest } = init;
  return {
    id: uid(),
    type,
    parentId: state.boardId,
    section: 'canvas',
    columnId: null,
    x: 0,
    y: 0,
    w: DEFAULT_WIDTH[type],
    z: maxZ() + 1,
    color: null,
    createdAt: now,
    updatedAt: now,
    ...rest,
    content: { ...defaultContent(type), ...content } as ContentByType[T],
  };
}

export function addElements(els: El[], { select = true, edit = false, coalesce }: { select?: boolean; edit?: boolean; coalesce?: string } = {}) {
  const changes: Record<string, El> = {};
  for (const el of els) changes[el.id] = el;
  commit(changes, { coalesce });
  if (select) setState({ selection: els.map((e) => e.id), editingId: edit && els.length === 1 ? els[0].id : null });
}

// Next order value to append to a column, or to insert before `beforeId`.
export function columnOrderAt(columnId: string, index: number, exclude: string[] = []): number {
  const kids = columnChildren(columnId).filter((k) => !exclude.includes(k.id));
  if (kids.length === 0) return 1;
  if (index <= 0) return (kids[0].order ?? 0) - 1;
  if (index >= kids.length) return (kids[kids.length - 1].order ?? 0) + 1;
  return ((kids[index - 1].order ?? 0) + (kids[index].order ?? 0)) / 2;
}

// ---------------------------------------------------------------- trash

export function trashElements(ids: string[]) {
  const now = Date.now();
  const changes: Record<string, El> = {};
  for (const id of ids) {
    const el = state.elements[id];
    if (el && el.section === 'canvas') changes[id] = { ...el, section: 'trash', trashedAt: now, updatedAt: now } as El;
  }
  commit(changes);
  setState({ selection: [], editingId: null });
  const n = Object.keys(changes).length;
  if (n) toast(t(n === 1 ? 'Moved 1 item to Trash' : 'Moved {n} items to Trash', { n }));
}

export function restoreElement(id: string) {
  const el = state.elements[id];
  if (!el) return;
  const parent = state.elements[el.parentId];
  const parentOk = el.parentId === ROOT_ID || (parent && parent.section === 'canvas');
  const column = el.columnId ? state.elements[el.columnId] : null;
  const columnOk = !el.columnId || (column && column.section === 'canvas');
  commit({
    [id]: {
      ...el,
      section: 'canvas',
      trashedAt: null,
      parentId: parentOk ? el.parentId : ROOT_ID,
      columnId: columnOk ? el.columnId : null,
      updatedAt: Date.now(),
    } as El,
  });
}

export function deleteForever(ids: string[]) {
  const changes: Record<string, null> = {};
  for (const id of ids) {
    changes[id] = null;
    for (const dep of dependents(id)) changes[dep] = null;
  }
  // Lines attached to deleted elements become free-floating.
  const extra: Record<string, El> = {};
  for (const el of Object.values(state.elements)) {
    if (el.type !== 'line' || el.id in changes) continue;
    const { from, to } = el.content;
    if ((from.id && from.id in changes) || (to.id && to.id in changes)) {
      extra[el.id] = {
        ...el,
        content: {
          ...el.content,
          from: from.id && from.id in changes ? { x: from.x, y: from.y } : from,
          to: to.id && to.id in changes ? { x: to.x, y: to.y } : to,
        },
      };
    }
  }
  commit({ ...extra, ...changes });
}

// ---------------------------------------------------------------- navigation & ui

export function navigate(boardId: string) {
  if (state.publicRoot && boardId === ROOT_ID) boardId = state.publicRoot;
  const hash = boardId === ROOT_ID ? '#/' : `#/b/${boardId}`;
  if (location.hash !== hash) location.hash = hash;
  setState({ boardId, selection: [], editingId: null, tool: null });
}

// ---------------------------------------------------------------- split view

const PANES_KEY = 'cn:panes';
let panesRestored = false;

function savePanes() {
  if (!panesRestored || state.readOnly) return;
  try {
    localStorage.setItem(api.userKey(PANES_KEY), JSON.stringify({ panes: state.panes, activePane: state.activePane, maxPane: state.maxPane }));
  } catch {}
}

// The split layout comes back after a reload; the address bar still decides the active pane's board.
function restorePanes() {
  panesRestored = true;
  let saved: { panes?: Pane[]; activePane?: string; maxPane?: string | null } = {};
  try {
    saved = JSON.parse(localStorage.getItem(api.userKey(PANES_KEY)) || '{}');
  } catch {}
  const valid = (b: string | null) => (b === null || b === ROOT_ID || (state.elements[b]?.type === 'board' && state.elements[b].section === 'canvas') ? b : null);
  const panes = (Array.isArray(saved.panes) ? saved.panes : [])
    .filter((p) => p && typeof p.id === 'string' && /^[\w-]+$/.test(p.id))
    .map((p) => ({ id: p.id, boardId: valid(typeof p.boardId === 'string' ? p.boardId : null) }));
  if (panes.length < 2) return savePanes();
  const activePane = panes.some((p) => p.id === saved.activePane && p.boardId) ? saved.activePane! : panes.find((p) => p.boardId)?.id;
  if (!activePane) return savePanes();
  const fromHash = location.hash.startsWith('#/b/') ? boardFromHash() : null;
  const next = panes.map((p) => (p.id === activePane && fromHash ? { ...p, boardId: fromHash } : p));
  const boardId = next.find((p) => p.id === activePane)!.boardId!;
  setState({ panes: next, activePane, maxPane: panes.some((p) => p.id === saved.maxPane) ? saved.maxPane! : null, boardId });
  syncHash();
}

function syncHash() {
  const hash = state.boardId === ROOT_ID ? '#/' : `#/b/${state.boardId}`;
  if (location.hash !== hash && !state.readOnly) history.replaceState(null, '', hash);
}

// Makes a pane the one the toolbar, keys and menus act on. Selection stays, so cards
// picked in one pane can still be deleted or moved after clicking another.
export function setActivePane(id: string) {
  const pane = state.panes.find((p) => p.id === id);
  if (!pane?.boardId || (id === state.activePane && pane.boardId === state.boardId)) return;
  setState({ activePane: id, boardId: pane.boardId, editingId: null, tool: null, captionEditId: null });
  syncHash();
}

// A new pane opens on Home: the full board, where any board card can be opened.
export function addPane() {
  const id = uid();
  setState({ panes: [...state.panes, { id, boardId: state.publicRoot ?? ROOT_ID }], maxPane: null });
  setActivePane(id);
  return id;
}

// Shows another board in a pane without making it active (or with, if it already is).
export function setPaneBoard(id: string, boardId: string) {
  if (id === state.activePane) {
    setState({ boardId, selection: [], editingId: null, tool: null });
    syncHash();
  } else setState({ panes: state.panes.map((p) => (p.id === id ? { ...p, boardId } : p)) });
}

export function openInPane(id: string, boardId: string) {
  setState({ panes: state.panes.map((p) => (p.id === id ? { ...p, boardId } : p)) });
  setActivePane(id);
}

export function closePane(id: string) {
  if (state.panes.length < 2) return;
  const panes = state.panes.filter((p) => p.id !== id);
  const maxPane = state.maxPane === id ? null : state.maxPane;
  if (id !== state.activePane) return setState({ panes, maxPane });
  const next = panes.find((p) => p.boardId);
  if (!next) return setState({ panes: [{ ...panes[0], boardId: state.boardId }, ...panes.slice(1)], activePane: panes[0].id, maxPane });
  setState({ panes, activePane: next.id, boardId: next.boardId!, maxPane, editingId: null, tool: null });
  syncHash();
}

// One pane fills the window; the same call brings the others back.
export function toggleMaximize(id = state.activePane) {
  if (state.panes.length < 2) return;
  setState({ maxPane: state.maxPane ? null : id });
  if (state.maxPane) setActivePane(id);
}

export function focusPaneAt(index: number) {
  const pane = state.panes[index];
  if (!pane) return;
  if (state.maxPane && state.maxPane !== pane.id) setState({ maxPane: pane.id });
  setActivePane(pane.id);
}

window.addEventListener('hashchange', () => {
  const id = boardFromHash();
  if (id !== state.boardId) setState({ boardId: id, selection: [], editingId: null, tool: null });
  const card = cardFromHash();
  if (card) setState({ focusRequest: { id: card, nonce: Date.now() } });
});

export function syncedCount(syncId: string | null | undefined, elements = state.elements): number {
  if (!syncId) return 0;
  let n = 0;
  for (const el of Object.values(elements)) if (el.syncId === syncId && el.section !== 'trash') n++;
  return n;
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem('cn:theme', theme);
  } catch {}
  setState({ theme });
}

export function setHand(hand: boolean) {
  try {
    localStorage.setItem('cn:hand', hand ? '1' : '0');
  } catch {}
  if ((document.activeElement as HTMLElement | null)?.isContentEditable) (document.activeElement as HTMLElement).blur();
  setState(hand ? { hand, selection: [], editingId: null, tool: null, captionEditId: null } : { hand });
}

export function toast(text: string) {
  setState({ toast: { text: t(text), nonce: Date.now() } });
}

export function select(ids: string[]) {
  setState({ selection: ids, editingId: state.editingId && ids.includes(state.editingId) ? state.editingId : null });
}

export function startEditing(id: string | null) {
  if (state.readOnly && id) return;
  setState({ editingId: id, selection: id ? [id] : state.selection });
}
