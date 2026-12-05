import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { safeUrl } from '../sanitize';
import {
  addElements,
  columnOrderAt,
  commit,
  getState,
  makeElement,
  maxZ,
  navigate,
  setHand,
  setState,
  startEditing,
  useStore,
  selectExactly,
  setActivePane,
} from '../store';
import { COLUMN_CHILD_TYPES, type El, type LineEnd, type Rect } from '../types';
import {
  allRects,
  contains,
  getViewport,
  intersects,
  registerCanvas,
  replaceRects,
  screenToWorld,
  setViewport,
  useViewport,
  zoomAt,
  centerOn,
  getRect,
  canvasRect,
  MIN_ZOOM,
  MAX_ZOOM,
  paneAt,
  paneKey,
} from '../viewport';
import { addFiles, addLink, addTextNote, boardUrl, columnIndexAt, isUrl, moveToBoard, transferToBoard, type TransferMode } from '../actions';
import { modeOf, setPaneDrop, showDropMenu } from '../paneDrop';
import { openDrawing } from '../elements/Sketch';
import { openDocument } from '../elements/MoreBodies';
import { ROOT_ID } from '../types';
import { CanvasContext, type CanvasApi, type DragState, type DropTarget } from './canvasContext';
import { ItemFrame } from './ItemFrame';
import { LinesLayer, type LineDraft } from './LinesLayer';
import { ContextMenu, type MenuState } from './ContextMenu';
import { SelectionBar } from './SelectionBar';
import { AreaPointers } from './AreaPointers';
import { ElementBody } from '../elements/ElementBody';
import { t } from '../i18n';
import { union, useRectsVersion } from '../viewport';

// A dashed frame around each group that has a selected card, so it's clear what belongs together.
function GroupOutlines({ drag, boardId, paneId }: { drag: DragState | null; boardId: string; paneId: string }) {
  useRectsVersion();
  const groups = useStore((s) => {
    const ids = new Set<string>();
    for (const id of s.selection) if (s.elements[id]?.groupId) ids.add(s.elements[id].groupId!);
    if (!ids.size) return '';
    return [...ids]
      .map((g) => Object.values(s.elements).filter((el) => el.groupId === g && el.section === 'canvas' && !el.columnId && el.parentId === boardId).map((el) => el.id).join(','))
      .filter((list) => list.includes(','))
      .join(';');
  });
  if (!groups) return null;
  const rects = allRects(paneId);
  return (
    <>
      {groups.split(';').map((list) => {
        const rs = list.split(',').flatMap((id) => rects.get(id) ?? []);
        if (rs.length < 2) return null;
        const box = union(rs);
        const moving = drag && list.split(',').every((id) => drag.ids.includes(id));
        const pad = 8;
        return (
          <div
            key={list}
            className="group-outline"
            style={{ left: box.x - pad, top: box.y - pad, width: box.w + pad * 2, height: box.h + pad * 2, transform: moving ? `translate(${drag.dx}px, ${drag.dy}px)` : undefined }}
          />
        );
      })}
    </>
  );
}

type Gesture =
  | { kind: 'pan'; startX: number; startY: number; vx: number; vy: number; touchTap?: { t0: number; moved: boolean } }
  | { kind: 'pinch'; d0: number; mid0: { x: number; y: number }; vp0: { x: number; y: number; zoom: number } }
  | { kind: 'touch-item'; id: string; startX: number; startY: number; vx: number; vy: number; t0: number; armed: boolean; wasSelected: boolean }
  | { kind: 'marquee'; start: { x: number; y: number }; base: string[] }
  | {
      kind: 'item';
      id: string;
      startClient: { x: number; y: number };
      startWorld: { x: number; y: number };
      moved: boolean;
      wasSelected: boolean;
      shift: boolean;
      exact?: boolean;
      ids: string[];
    }
  | { kind: 'resize'; id: string; startX: number; startW: number }
  | { kind: 'line-new'; from: LineEnd }
  | { kind: 'line-end'; lineId: string; which: 'from' | 'to' };

const DRAG_THRESHOLD = 4;
// Touch: hold this long before a card can be dragged (otherwise the finger pans the board).
const LONG_PRESS_MS = 380;
const MENU_PRESS_MS = 750;
const TAP_SLOP = 8;
// Clicking an already-selected card of these types starts editing it.
const CLICK_TO_EDIT = new Set(['note', 'heading', 'todo', 'column', 'link', 'swatch', 'table', 'comment', 'reminder']);

function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

// Top-level elements of the board, ordered by z. Returned as a joined string
// so content edits don't re-render the whole canvas.
function topLevelKey(s: ReturnType<typeof getState>, boardId: string) {
  return Object.values(s.elements)
    .filter((el) => el.parentId === boardId && el.section === 'canvas' && !el.columnId && el.type !== 'line')
    .sort((a, b) => a.z - b.z)
    .map((el) => el.id)
    .join(',');
}

// The smallest visible element under a world point (column children beat their column).
function elementAt(point: { x: number; y: number }, exclude: Set<string> = new Set()): string | null {
  const { elements } = getState();
  let best: string | null = null;
  let bestArea = Infinity;
  for (const [id, r] of allRects()) {
    if (exclude.has(id) || elements[id]?.type === 'line') continue;
    if (contains(r, point) && r.w * r.h < bestArea) {
      best = id;
      bestArea = r.w * r.h;
    }
  }
  return best;
}

export function Canvas({ paneId = 'main', boardId }: { paneId?: string; boardId: string }) {
  const active = useStore((s) => s.activePane === paneId);
  const split = useStore((s) => s.panes.length > 1);
  const vpKey = paneKey(paneId, boardId);
  const toolState = useStore((s) => s.tool);
  const tool = active ? toolState : null;
  const hand = useStore((s) => s.hand);
  const loaded = useStore((s) => s.loaded);
  const focusRequest = useStore((s) => s.focusRequest);
  const ids = useStore((s) => topLevelKey(s, boardId));
  const topLevel = useMemo(() => (ids ? ids.split(',') : []), [ids]);
  const vp = useViewport(vpKey);
  const appearance = useStore((s) => {
    const b = s.elements[boardId] ?? (boardId === ROOT_ID ? s.elements[ROOT_ID] : undefined);
    return b?.type === 'board' ? `${b.content.background ?? ''}|${b.content.hideGrid ? 1 : 0}` : '|0';
  });
  const [background, hideGrid] = appearance.split('|');
  const darkBackground = isDark(background);
  const locked = useStore((s) => {
    const b = s.elements[boardId];
    return b?.type === 'board' && !!b.content.protected && !b.content.unlocked;
  });

  const canvasRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const spaceDown = useRef(false);
  const [panning, setPanning] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [lineDraft, setLineDraft] = useState<LineDraft | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  // Touch taps are handled by handleTap; ignore the browser's synthetic dblclick/contextmenu for them.
  const lastPointerType = useRef('mouse');
  const timers = useRef<number[]>([]);
  const lastTap = useRef<{ t: number; x: number; y: number; id: string | null }>({ t: 0, x: 0, y: 0, id: null });
  const clearTimers = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
  };

  useEffect(() => {
    registerCanvas(canvasRef.current, boardId, paneId);
    return () => registerCanvas(null, boardId, paneId);
  }, [boardId, paneId]);

  // ------------------------------------------------------------ measuring

  const measure = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    const zoom = getViewport(vpKey).zoom;
    const origin = world.getBoundingClientRect();
    const next = new Map<string, Rect>();
    world.querySelectorAll<HTMLElement>('[data-el]').forEach((node) => {
      const r = node.getBoundingClientRect();
      next.set(node.dataset.el!, {
        x: (r.left - origin.left) / zoom,
        y: (r.top - origin.top) / zoom,
        w: r.width / zoom,
        h: r.height / zoom,
      });
    });
    replaceRects(next, paneId);
  }, [vpKey, paneId]);

  const observer = useMemo(() => {
    let frame = 0;
    return new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
  }, [measure]);
  useEffect(() => () => observer.disconnect(), [observer]);

  useLayoutEffect(() => {
    measure();
  });

  // ------------------------------------------------------------ focus requests (search, etc.)

  useEffect(() => {
    if (!focusRequest || !loaded || !active) return;
    const raf = requestAnimationFrame(() => {
      const el = getState().elements[focusRequest.id];
      const targetId = el?.columnId ?? focusRequest.id;
      const r = getRect(focusRequest.id) ?? getRect(targetId);
      if (r) centerOn(vpKey, r, Math.max(getViewport(vpKey).zoom, 0.8));
      setState({ selection: [focusRequest.id], focusRequest: null });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusRequest, boardId, loaded, ids, active, vpKey]);

  // ------------------------------------------------------------ wheel & keys

  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.scrollable')) return;
      e.preventDefault();
      setActivePane(paneId);
      const bid = vpKey;
      if (e.ctrlKey || e.metaKey) {
        zoomAt(bid, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), e.clientX, e.clientY);
      } else {
        const v = getViewport(bid);
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        const scale = e.deltaMode === 1 ? 20 : 1;
        setViewport(bid, { ...v, x: v.x - dx * scale, y: v.y - dy * scale });
      }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [vpKey, paneId]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTypingTarget(e.target) && !spaceDown.current) {
        spaceDown.current = true;
        setPanning(true);
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceDown.current = false;
        if (gesture.current?.kind !== 'pan') setPanning(false);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // ------------------------------------------------------------ gestures

  const capture = (e: RPointerEvent) => {
    canvasRef.current?.setPointerCapture(e.pointerId);
  };

  const startPan = (e: RPointerEvent) => {
    const v = getViewport(vpKey);
    gesture.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, vx: v.x, vy: v.y };
    setPanning(true);
    capture(e);
  };

  const startLine = (e: RPointerEvent, fromId: string | null) => {
    const p = screenToWorld(e.clientX, e.clientY);
    const from: LineEnd = { id: fromId, x: p.x, y: p.y };
    gesture.current = { kind: 'line-new', from };
    setLineDraft({ from, to: { x: p.x, y: p.y } });
    capture(e);
  };

  const onBackgroundPointerDown = (e: RPointerEvent) => {
    setMenu(null);
    if (e.button === 2) return;
    // Move mode: cards don't take pointer events (CSS), so every drag lands here and pans.
    if (getState().hand) return startPan(e);
    if (e.pointerType === 'touch' && !tool) return startTouchBackground(e);
    if (e.button === 1 || spaceDown.current) return startPan(e);
    if (e.button !== 0) return;
    if (isTypingTarget(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (tool === 'line') return startLine(e, null);
    const start = screenToWorld(e.clientX, e.clientY);
    const base = e.shiftKey ? getState().selection : [];
    gesture.current = { kind: 'marquee', start, base };
    setState({ selection: base, editingId: null });
    capture(e);
  };

  const onItemPointerDown: CanvasApi['onItemPointerDown'] = (e, el) => {
    setMenu(null);
    if (e.button === 2) {
      e.stopPropagation();
      return;
    }
    if (e.button === 1 || spaceDown.current) {
      e.stopPropagation();
      return startPan(e);
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const state = getState();
    // Text editing inside the element being edited keeps native behaviour.
    if (state.editingId === el.id && (isTypingTarget(target) || target.closest('[data-editor]'))) {
      e.stopPropagation();
      return;
    }
    if (target.closest('[data-nodrag]')) {
      e.stopPropagation();
      if (!state.selection.includes(el.id)) setState({ selection: [el.id], editingId: null });
      return;
    }
    e.stopPropagation();
    if (isTypingTarget(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (tool === 'line') return startLine(e, el.id);
    if (target.closest('[data-resize]')) {
      gesture.current = { kind: 'resize', id: el.id, startX: e.clientX, startW: el.w };
      capture(e);
      return;
    }
    if (e.pointerType === 'touch') return startTouchItem(e, el.id, state.selection.includes(el.id));
    const wasSelected = state.selection.includes(el.id);
    let selection = state.selection;
    const exact = (e.ctrlKey || e.metaKey) && !e.shiftKey && !!el.groupId;
    if (exact) selectExactly([el.id]);
    else {
      if (e.shiftKey) selection = wasSelected ? selection : [...selection, el.id];
      else if (!wasSelected) selection = [el.id];
      setState({ selection, editingId: state.editingId === el.id ? el.id : null });
    }
    selection = getState().selection;
    gesture.current = {
      kind: 'item',
      id: el.id,
      startClient: { x: e.clientX, y: e.clientY },
      startWorld: screenToWorld(e.clientX, e.clientY),
      moved: false,
      wasSelected,
      shift: e.shiftKey,
      exact,
      ids: selection,
    };
    // Pointer capture starts with the drag itself, so clicks and double-clicks still reach the card.
  };

  // ------------------------------------------------------------ touch

  // One finger on empty board pans; holding still first starts a selection box.
  const startTouchBackground = (e: RPointerEvent) => {
    const v = getViewport(vpKey);
    gesture.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, vx: v.x, vy: v.y, touchTap: { t0: Date.now(), moved: false } };
    capture(e);
    const start = screenToWorld(e.clientX, e.clientY);
    clearTimers();
    timers.current.push(
      window.setTimeout(() => {
        const g = gesture.current;
        if (g?.kind === 'pan' && g.touchTap && !g.touchTap.moved) {
          navigator.vibrate?.(10);
          gesture.current = { kind: 'marquee', start, base: [] };
          setState({ selection: [], editingId: null });
        }
      }, LONG_PRESS_MS + 120),
    );
  };

  // One finger on a card: a quick swipe pans, a hold arms dragging, a longer still hold opens the menu.
  const startTouchItem = (e: RPointerEvent, id: string, wasSelected: boolean) => {
    const v = getViewport(vpKey);
    gesture.current = { kind: 'touch-item', id, startX: e.clientX, startY: e.clientY, vx: v.x, vy: v.y, t0: Date.now(), armed: false, wasSelected };
    capture(e);
    clearTimers();
    const x = e.clientX;
    const y = e.clientY;
    timers.current.push(
      window.setTimeout(() => {
        const g = gesture.current;
        if (g?.kind !== 'touch-item' || g.id !== id) return;
        g.armed = true;
        navigator.vibrate?.(8);
        setArmedId(id);
        const sel = getState().selection;
        if (!sel.includes(id)) setState({ selection: [id], editingId: null });
      }, LONG_PRESS_MS),
      window.setTimeout(() => {
        const g = gesture.current;
        if (g?.kind !== 'touch-item' || g.id !== id || !g.armed) return;
        gesture.current = null;
        setArmedId(null);
        const sel = getState().selection;
        setMenu({ x, y, targetIds: sel.includes(id) ? sel : [id] });
      }, MENU_PRESS_MS),
    );
  };

  const onPointerDownCapture = (e: RPointerEvent) => {
    setActivePane(paneId);
    lastPointerType.current = e.pointerType;
    if (e.pointerType !== 'touch') return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size !== 2) return;
    // Second finger: switch to pinch zoom, abandoning whatever the first finger started.
    e.stopPropagation();
    clearTimers();
    setArmedId(null);
    setDrag(null);
    setMarquee(null);
    setLineDraft(null);
    const [a, b] = [...touches.current.values()];
    gesture.current = {
      kind: 'pinch',
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      vp0: { ...getViewport(vpKey) },
    };
    capture(e);
  };

  const handleTap = (e: RPointerEvent, id: string | null, wasSelected: boolean) => {
    const now = Date.now();
    const prev = lastTap.current;
    const isDouble = now - prev.t < 320 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 30 && prev.id === id;
    lastTap.current = { t: isDouble ? 0 : now, x: e.clientX, y: e.clientY, id };
    const el = id ? getState().elements[id] : undefined;
    if (!id) {
      if (isDouble) {
        const p = screenToWorld(e.clientX, e.clientY);
        addElements([makeElement('note', { x: Math.round(p.x - 20), y: Math.round(p.y - 20) })], { edit: true });
      } else setState({ selection: [], editingId: null });
      return;
    }
    if (!el) return;
    if (isDouble) return onItemDoubleClick(e as unknown as React.MouseEvent, el);
    if (wasSelected && getState().selection.length === 1 && CLICK_TO_EDIT.has(el.type)) startEditing(id);
    else setState({ selection: [id], editingId: getState().editingId === id ? id : null });
  };

  const onLineHandleDown = (e: RPointerEvent, lineId: string, which: 'from' | 'to') => {
    e.stopPropagation();
    gesture.current = { kind: 'line-end', lineId, which };
    const line = getState().elements[lineId];
    if (line?.type === 'line') setLineDraft({ lineId, from: line.content.from, to: line.content.to });
    capture(e);
  };

  const onLinePointerDown = (e: RPointerEvent, line: El) => {
    onItemPointerDown(e, line);
  };

  function computeDropTarget(point: { x: number; y: number }, moving: string[]): DropTarget | null {
    const { elements } = getState();
    const exclude = new Set(moving);
    for (const id of moving) for (const [cid, el] of Object.entries(elements)) if (el.columnId === id) exclude.add(cid);
    const rects = allRects();
    // A board card under the pointer takes everything.
    let board: El | null = null;
    for (const [id, r] of rects) {
      const el = elements[id];
      if (el?.type === 'board' && !exclude.has(id) && contains(r, point) && (!board || el.z > board.z)) board = el;
    }
    if (board) return { kind: 'board', id: board.id };
    const allColumnable = moving.every((id) => elements[id] && COLUMN_CHILD_TYPES.includes(elements[id].type));
    if (!allColumnable) return null;
    let column: El | null = null;
    for (const [id, r] of rects) {
      const el = elements[id];
      if (el?.type === 'column' && !exclude.has(id) && contains(r, point, 6) && (!column || el.z > column.z)) column = el;
    }
    if (column) return { kind: 'column', id: column.id, index: columnIndexAt(column.id, point.y, moving) };
    return null;
  }

  const onPointerMove = (e: RPointerEvent) => {
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const p = screenToWorld(e.clientX, e.clientY);
    switch (g.kind) {
      case 'pinch': {
        if (touches.current.size < 2) return;
        const [a, b] = [...touches.current.values()];
        const r = canvasRect();
        const left = r?.left ?? 0;
        const top = r?.top ?? 0;
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (g.vp0.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / g.d0));
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const wx = (g.mid0.x - left - g.vp0.x) / g.vp0.zoom;
        const wy = (g.mid0.y - top - g.vp0.y) / g.vp0.zoom;
        setViewport(vpKey, { zoom, x: mid.x - left - wx * zoom, y: mid.y - top - wy * zoom });
        break;
      }
      case 'touch-item': {
        const dist = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
        if (dist < TAP_SLOP) return;
        clearTimers();
        setArmedId(null);
        if (!g.armed) {
          // Moved before the hold: treat it as panning the board.
          gesture.current = { kind: 'pan', startX: g.startX, startY: g.startY, vx: g.vx, vy: g.vy };
          setViewport(vpKey, { ...getViewport(vpKey), x: g.vx + e.clientX - g.startX, y: g.vy + e.clientY - g.startY });
          return;
        }
        // Held, then moved: drag the card (and the rest of the selection).
        const sel = getState().selection.includes(g.id) ? getState().selection : [g.id];
        gesture.current = {
          kind: 'item',
          id: g.id,
          startClient: { x: g.startX, y: g.startY },
          startWorld: screenToWorld(g.startX, g.startY),
          moved: false,
          wasSelected: true,
          shift: false,
          ids: sel,
        };
        onPointerMove(e);
        return;
      }
      case 'pan': {
        if (g.touchTap && !g.touchTap.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > TAP_SLOP) {
          g.touchTap.moved = true;
          clearTimers();
        }
        const v = getViewport(vpKey);
        setViewport(vpKey, { ...v, x: g.vx + e.clientX - g.startX, y: g.vy + e.clientY - g.startY });
        break;
      }
      case 'marquee': {
        const r = { x: Math.min(g.start.x, p.x), y: Math.min(g.start.y, p.y), w: Math.abs(p.x - g.start.x), h: Math.abs(p.y - g.start.y) };
        setMarquee(r);
        const { elements } = getState();
        const hits: string[] = [];
        for (const [id, rect] of allRects()) {
          const el = elements[id];
          if (el && !el.columnId && intersects(r, rect)) hits.push(id);
        }
        for (const el of Object.values(elements)) {
          if (el.type !== 'line' || el.parentId !== boardId || el.section !== 'canvas') continue;
          const box = lineBox(el);
          if (box && intersects(r, box)) hits.push(el.id);
        }
        setState({ selection: [...new Set([...g.base, ...hits])] });
        break;
      }
      case 'item': {
        if (!g.moved && Math.hypot(e.clientX - g.startClient.x, e.clientY - g.startClient.y) < DRAG_THRESHOLD) return;
        if (!g.moved) {
          g.moved = true;
          capture(e);
          // Dragging something selected along with its column parent would double-move it.
          const { elements } = getState();
          g.ids = g.ids.filter((id) => !(elements[id]?.columnId && g.ids.includes(elements[id].columnId!)) && !elements[id]?.locked);
          if (g.ids.length === 0) return;
          setState({ editingId: null });
        }
        const startRects = drag?.startRects ?? new Map(g.ids.map((id) => [id, allRects().get(id) ?? lineBox(getState().elements[id]) ?? { x: 0, y: 0, w: 0, h: 0 }]));
        const dx = p.x - g.startWorld.x;
        const dy = p.y - g.startWorld.y;
        // Dropping on a breadcrumb moves the cards up to that board (Milanote does this too).
        const crumb = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-crumb]');
        document.querySelectorAll('.crumb.drop-target').forEach((n) => n !== crumb && n.classList.remove('drop-target'));
        crumb?.classList.add('drop-target');
        let target: DropTarget | null = crumb ? { kind: 'board', id: crumb.dataset.crumb! } : null;
        // Over another split pane: the cards go to that pane's board.
        const over = crumb ? null : paneAt(e.clientX, e.clientY);
        const overBoard = over && over !== paneId ? getState().panes.find((pn) => pn.id === over)?.boardId : null;
        if (over && overBoard) {
          const w = screenToWorld(e.clientX, e.clientY, paneKey(over, overBoard));
          // A board card under the pointer in that pane takes the cards inside it.
          const { elements } = getState();
          let into: El | null = null;
          for (const [id, r] of allRects(over)) {
            const b = elements[id];
            if (b?.type === 'board' && !g.ids.includes(id) && contains(r, w) && (!into || b.z > into.z)) into = b;
          }
          markInto(into ? `.pane[data-pane="${over}"] [data-el="${into.id}"]` : null);
          target = into
            ? { kind: 'pane', id: over, boardId: into.id, x: w.x, y: w.y, clientX: e.clientX, clientY: e.clientY, into: true }
            : { kind: 'pane', id: over, boardId: overBoard, x: w.x, y: w.y, clientX: e.clientX, clientY: e.clientY };
        } else {
          markInto(null);
          if (!crumb) target = computeDropTarget(p, g.ids);
        }
        setPaneDrop(target?.kind === 'pane' ? { pane: target.id, x: e.clientX, y: e.clientY, n: g.ids.length, mode: modeOf(e) } : null);
        setDrag({ ids: g.ids, dx, dy, startRects, target, startWorld: g.startWorld });
        break;
      }
      case 'resize': {
        const zoom = getViewport(vpKey).zoom;
        const el = getState().elements[g.id];
        if (!el) return;
        const min = el.type === 'swatch' ? 80 : 140;
        const w = Math.max(min, Math.min(1600, Math.round(g.startW + (e.clientX - g.startX) / zoom)));
        commit({ [g.id]: { ...el, w, updatedAt: Date.now() } as El }, { coalesce: `resize:${g.id}` });
        break;
      }
      case 'line-new': {
        setLineDraft({ from: g.from, to: { x: p.x, y: p.y, id: elementAt(p, new Set(g.from.id ? [g.from.id] : [])) } });
        break;
      }
      case 'line-end': {
        const line = getState().elements[g.lineId];
        if (line?.type !== 'line') return;
        const other = line.content[g.which === 'from' ? 'to' : 'from'];
        const end = { x: p.x, y: p.y, id: elementAt(p, new Set(other.id ? [other.id] : [])) };
        setLineDraft({ lineId: g.lineId, from: g.which === 'from' ? end : line.content.from, to: g.which === 'to' ? end : line.content.to });
        break;
      }
    }
  };

  const finishItemDrag = (d: DragState, e: RPointerEvent) => {
    const state = getState();
    const { elements } = state;
    const target = d.target;
    if (target?.kind === 'pane') {
      const start = d.startWorld ?? { x: 0, y: 0 };
      let dx = target.x - start.x;
      let dy = target.y - start.y;
      if (target.into) {
        // Inside a board card: placed to the right of what's already there, like moving to a board.
        const box = union([...d.startRects.values()]);
        const existing = Object.values(elements).filter((x) => x.parentId === target.boardId && x.section === 'canvas' && !x.columnId);
        dx = (existing.length ? Math.max(...existing.map((x) => x.x + x.w)) + 60 : 80) - box.x;
        dy = 80 - box.y;
      }
      const go = (mode: TransferMode) => {
        const landed = transferToBoard(d.ids, target.boardId, dx, dy, mode, d.startRects);
        if (!landed.length) return;
        setActivePane(target.id);
        if (!target.into) setState({ selection: landed });
      };
      const mode = modeOf(e);
      // No key held: ask, like a file manager does.
      if (mode) go(mode);
      else showDropMenu({ x: target.clientX, y: target.clientY, onPick: go });
      return;
    }
    if (target?.kind === 'board') {
      moveToBoard(d.ids, target.id);
      return;
    }
    const changes: Record<string, El> = {};
    const now = Date.now();
    let z = maxZ();
    // Raised in their current stacking order, so a group's voice notes stay above its picture.
    d = { ...d, ids: [...d.ids].sort((a, b) => (elements[a]?.z ?? 0) - (elements[b]?.z ?? 0)) };
    if (target?.kind === 'column') {
      let order = columnOrderAt(target.id, target.index, d.ids);
      const step = 0.001;
      const sorted = [...d.ids].sort((a, b) => (d.startRects.get(a)?.y ?? 0) - (d.startRects.get(b)?.y ?? 0));
      for (const id of sorted) {
        const el = elements[id];
        changes[id] = { ...el, columnId: target.id, order, groupId: null, updatedAt: now } as El;
        order += step;
      }
    } else {
      for (const id of d.ids) {
        const el = elements[id];
        if (!el) continue;
        if (el.type === 'line') {
          const c = el.content;
          const shift = (end: LineEnd) => (end.id ? end : { ...end, x: end.x + d.dx, y: end.y + d.dy });
          changes[id] = { ...el, content: { ...c, from: shift(c.from), to: shift(c.to) }, updatedAt: now };
          continue;
        }
        const r = d.startRects.get(id);
        const fromColumn = !!el.columnId;
        changes[id] = {
          ...el,
          columnId: null,
          x: Math.round((fromColumn && r ? r.x : el.x) + d.dx),
          y: Math.round((fromColumn && r ? r.y : el.y) + d.dy),
          w: fromColumn && r ? Math.round(r.w) : el.w,
          z: ++z,
          updatedAt: now,
        } as El;
      }
    }
    commit(changes);
  };

  const onPointerUp = (e: RPointerEvent) => {
    if (e.pointerType === 'touch') touches.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.kind === 'pinch') {
      // Lifting one of two fingers ends the pinch; the other finger does nothing until lifted.
      if (touches.current.size < 2) gesture.current = null;
      return;
    }
    gesture.current = null;
    clearTimers();
    setArmedId(null);
    if (!spaceDown.current) setPanning(false);
    if (!g) return;
    switch (g.kind) {
      case 'touch-item':
        if (e.type === 'pointerup') handleTap(e, g.id, g.wasSelected);
        break;
      case 'pan':
        if (g.touchTap && !g.touchTap.moved && e.type === 'pointerup') handleTap(e, null, false);
        break;
      case 'marquee':
        setMarquee(null);
        break;
      case 'item': {
        if (g.moved && drag) {
          finishItemDrag(drag, e);
        } else if (!g.moved) {
          const el = getState().elements[g.id];
          if (g.shift && g.wasSelected) setState({ selection: getState().selection.filter((id) => id !== g.id) });
          else if (!g.shift && g.wasSelected && getState().selection.length === 1 && el && CLICK_TO_EDIT.has(el.type)) {
            // Clicking an already-selected card starts editing it.
            startEditing(g.id);
          } else if (!g.shift && !g.exact) setState({ selection: [g.id] });
        }
        setDrag(null);
        setPaneDrop(null);
        markInto(null);
        document.querySelectorAll('.crumb.drop-target').forEach((n) => n.classList.remove('drop-target'));
        break;
      }
      case 'line-new': {
        const p = screenToWorld(e.clientX, e.clientY);
        const draft = lineDraft;
        setLineDraft(null);
        setState({ tool: null });
        if (!draft) break;
        let to = draft.to;
        if (!to.id && Math.hypot(p.x - g.from.x, p.y - g.from.y) < 10) to = { x: g.from.x + 180, y: g.from.y };
        const line = makeElement('line', { content: { from: g.from, to, arrow: 'end' } });
        addElements([line]);
        break;
      }
      case 'line-end': {
        const draft = lineDraft;
        setLineDraft(null);
        const line = getState().elements[g.lineId];
        if (draft && line?.type === 'line') {
          commit({ [line.id]: { ...line, content: { ...line.content, from: draft.from, to: draft.to }, updatedAt: Date.now() } });
        }
        break;
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (lastPointerType.current === 'touch' || getState().hand) return;
    if (e.target !== canvasRef.current && e.target !== worldRef.current) return;
    const p = screenToWorld(e.clientX, e.clientY);
    const note = makeElement('note', { x: Math.round(p.x - 20), y: Math.round(p.y - 20) });
    addElements([note], { edit: true });
  };

  const onItemDoubleClick: CanvasApi['onItemDoubleClick'] = (e, el) => {
    e.stopPropagation?.();
    if (e.type === 'dblclick' && lastPointerType.current === 'touch') return;
    if (el.type === 'board' && (e.ctrlKey || e.metaKey)) window.open(boardUrl(el.id), '_blank');
    else if (el.type === 'board') navigate(el.id);
    else if (el.type === 'alias') {
      if (getState().elements[el.content.boardId]?.section === 'canvas') navigate(el.content.boardId);
    } else if (el.type === 'sketch') openDrawing(el.id);
    else if (el.type === 'document') openDocument(el.id);
    else if (el.type === 'link' && getState().editingId !== el.id && el.content.url) safeUrl(el.content.url) && window.open(el.content.url, '_blank', 'noopener');
    else if (el.type === 'image' || el.type === 'file') safeUrl(el.content.src) && window.open(el.content.src, '_blank', 'noopener');
    else if (el.type === 'voice') return; // its own buttons do everything
    else startEditing(el.id);
  };

  const onItemContextMenu: CanvasApi['onItemContextMenu'] = (e, el) => {
    e.preventDefault();
    e.stopPropagation();
    if (lastPointerType.current === 'touch') return;
    const sel = getState().selection;
    if (!sel.includes(el.id)) setState({ selection: [el.id], editingId: null });
    setMenu({ x: e.clientX, y: e.clientY, targetIds: sel.includes(el.id) ? sel : getState().selection });
  };

  const onBackgroundContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (lastPointerType.current === 'touch' || getState().hand) return;
    setState({ selection: [], editingId: null });
    setMenu({ x: e.clientX, y: e.clientY, targetIds: [], world: screenToWorld(e.clientX, e.clientY) });
  };

  // ------------------------------------------------------------ external drops

  const onDragOver = (e: React.DragEvent) => {
    setActivePane(paneId);
    if ([...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/uri-list' || t === 'text/plain')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setActivePane(paneId);
    if (getState().readOnly || getState().hand) return;
    const p = screenToWorld(e.clientX, e.clientY);
    const column = computeDropTarget(p, ['__external__']);
    const at = { x: p.x, y: p.y, ...(column?.kind === 'column' ? { columnId: column.id, index: column.index } : {}) };
    const files = [...e.dataTransfer.files];
    if (files.length) return void addFiles(files, at);
    const uri = e.dataTransfer.getData('text/uri-list').split('\n').find((l) => l && !l.startsWith('#'));
    const text = e.dataTransfer.getData('text/plain');
    if (uri && isUrl(uri)) addLink(uri, at);
    else if (text && isUrl(text)) addLink(text, at);
    else if (text.trim()) addTextNote(text, at);
  };

  // ------------------------------------------------------------ render

  const api: CanvasApi = { active, drag, armedId, onItemPointerDown, onItemDoubleClick, onItemContextMenu, observe: (n) => n && observer.observe(n) };
  const grid = 24 * vp.zoom;
  const ghosts = drag ? drag.ids.filter((id) => getState().elements[id]?.columnId) : [];

  return (
    <CanvasContext.Provider value={api}>
      <div
        ref={canvasRef}
        className={`canvas ${panning ? 'panning' : ''} ${hand ? 'hand' : ''} ${tool === 'line' ? 'tool-line' : ''} ${darkBackground ? 'dark-bg' : background ? 'light-bg' : ''}`}
        style={{
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${vp.x}px ${vp.y}px`,
          backgroundColor: background || undefined,
          backgroundImage: hideGrid === '1' ? 'none' : undefined,
        }}
        onPointerDownCapture={onPointerDownCapture}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={onBackgroundContextMenu}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <div ref={worldRef} className="world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
          <LinesLayer boardId={boardId} draft={lineDraft} drag={drag} onLinePointerDown={onLinePointerDown} onHandlePointerDown={onLineHandleDown} onLineContextMenu={onItemContextMenu} />
          {topLevel.map((id) => (
            <ItemFrame key={id} id={id} />
          ))}
          {ghosts.map((id) => {
            const el = getState().elements[id];
            const r = drag!.startRects.get(id);
            if (!el || !r) return null;
            return (
              <div key={`ghost-${id}`} className={`item item-${el.type} drag-ghost ${el.color ? `color-${el.color}` : ''}`} style={{ left: r.x + drag!.dx, top: r.y + drag!.dy, width: r.w }}>
                <ElementBody el={el} editing={false} selected />
              </div>
            );
          })}
          <GroupOutlines drag={drag} boardId={boardId} paneId={paneId} />
          {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
        {loaded && topLevel.length === 0 && !locked && <EmptyBoardHint />}
        {active && topLevel.length > 0 && !locked && <AreaPointers boardId={boardId} ids={topLevel} />}
        {!locked && (!split || active) && <ModeSwitch hand={hand} />}
        {locked && (
          <div className="lock-screen" onPointerDown={(e) => e.stopPropagation()}>
            <div className="lock-icon">🔒</div>
            <h2>{t('This board is password protected')}</h2>
            <p>{t('Enter password to view this board.')}</p>
            <button className="primary" onClick={() => setState({ modal: { kind: 'boardPassword', id: boardId, mode: 'unlock' } })}>
              {t('Unlock board')}
            </button>
          </div>
        )}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {!menu && active && <SelectionBar onMenu={setMenu} />}
    </CanvasContext.Provider>
  );
}

// The board card in another pane that dragged cards would go into.
function markInto(selector: string | null) {
  const next = selector ? document.querySelector(selector) : null;
  document.querySelectorAll('.pane-into').forEach((n) => n !== next && n.classList.remove('pane-into'));
  next?.classList.add('pane-into');
}

// Whether a custom board colour needs light text on top of it.
function isDark(hex: string) {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

export function lineBox(el: El | undefined): Rect | null {
  if (!el || el.type !== 'line') return null;
  const a = endPoint(el.content.from);
  const b = endPoint(el.content.to);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) || 1, h: Math.abs(a.y - b.y) || 1 };
}

function endPoint(end: LineEnd) {
  const r = end.id ? getRect(end.id) : undefined;
  return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : { x: end.x, y: end.y };
}

// Select (the cursor: click, edit and drag cards) or Move (the hand: drag anywhere to move around, nothing changes).
function ModeSwitch({ hand }: { hand: boolean }) {
  return (
    <div className="mode-switch" role="radiogroup" aria-label={t('Pointer mode')} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button role="radio" aria-checked={!hand} className={hand ? '' : 'on'} onClick={() => setHand(false)} title={t('Select and edit (V)')} aria-label={t('Select and edit (V)')}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path d="M6 3.5l12 7.2-5.3 1.2 3.2 6.1-2.4 1.3-3.2-6.2L6 17z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
        </svg>
      </button>
      <button role="radio" aria-checked={hand} className={hand ? 'on' : ''} onClick={() => setHand(true)} title={t('Move around only (H)')} aria-label={t('Move around only (H)')}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5v-8a1.5 1.5 0 0 1 3 0V12M14 5.5a1.5 1.5 0 0 1 3 0V12M17 8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14.2a1.6 1.6 0 0 1 2.5-2L8 13.5" />
        </svg>
      </button>
    </div>
  );
}

function EmptyBoardHint() {
  return (
    <div className="empty-hint">
      <h2>{t('This board is empty')}</h2>
      {matchMedia('(pointer: coarse)').matches ? (
        <p>{t('Double-tap anywhere to write a note, or tap a tool below. Pinch to zoom, drag with one finger to move around, and press and hold a card to move it.')}</p>
      ) : (
        <p>{t('Double-click anywhere to write a note, drag a tool in from the left, or drop images, files and links here.')}</p>
      )}
    </div>
  );
}
