// Shared state for split-view drags: the pane under a dragged card, the
// Move / Copy / Link menu shown after a plain drop, and which panes are
// showing the board picker.
import type { TransferMode } from './actions';

export type PaneDrop = { pane: string; x: number; y: number; n: number; mode: TransferMode | null } | null;
export type DropMenu = { x: number; y: number; onPick: (mode: TransferMode) => void } | null;

let paneDrop: PaneDrop = null;
let dropMenu: DropMenu = null;
const pickerFor = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export const getPaneDrop = () => paneDrop;
export const getDropMenu = () => dropMenu;
export const pickerCount = () => pickerFor.size;
export const pickerOpen = (id: string) => pickerFor.has(id);

export function setPaneDrop(next: PaneDrop) {
  if (!next && !paneDrop) return;
  if (next && paneDrop && next.pane === paneDrop.pane && next.x === paneDrop.x && next.y === paneDrop.y && next.mode === paneDrop.mode) return;
  paneDrop = next;
  emit();
}

export function showDropMenu(menu: DropMenu) {
  dropMenu = menu;
  emit();
}

export function openPicker(id: string) {
  pickerFor.add(id);
  emit();
}

export function closePicker(id: string) {
  if (pickerFor.delete(id)) emit();
}

// Shift moves, Ctrl (Cmd on a Mac) copies, both together link; nothing held asks.
export function modeOf(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): TransferMode | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.shiftKey) return 'link';
  if (mod) return 'copy';
  if (e.shiftKey) return 'move';
  return null;
}
