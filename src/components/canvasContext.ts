import { createContext, useContext, type PointerEvent, type MouseEvent } from 'react';
import type { El, Rect } from '../types';

export type DropTarget =
  | { kind: 'column'; id: string; index: number }
  | { kind: 'board'; id: string }
  // Another split pane: its board, and the pointer in that board's world.
  // `into`: dropped on a board card there, so the cards go inside that board.
  | { kind: 'pane'; id: string; boardId: string; x: number; y: number; clientX: number; clientY: number; into?: boolean };

export interface DragState {
  ids: string[];
  dx: number;
  dy: number;
  target: DropTarget | null;
  startRects: Map<string, Rect>;
  // Pointer position in the source board's world when the drag started.
  startWorld?: { x: number; y: number };
}

export interface CanvasApi {
  // This canvas is the active split pane (always true without a split).
  active: boolean;
  drag: DragState | null;
  // Card held long enough on a touch screen to be dragged.
  armedId: string | null;
  onItemPointerDown(e: PointerEvent, el: El): void;
  onItemDoubleClick(e: MouseEvent, el: El): void;
  onItemContextMenu(e: MouseEvent, el: El): void;
  observe(node: HTMLElement | null): void;
}

export const CanvasContext = createContext<CanvasApi | null>(null);

export function useCanvas(): CanvasApi {
  const ctx = useContext(CanvasContext);
  if (!ctx) throw new Error('useCanvas outside Canvas');
  return ctx;
}
