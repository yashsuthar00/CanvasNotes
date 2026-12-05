export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
export interface Recurring {
  at: string;
  tz: string;
  repeat?: Repeat;
  doneThrough?: number | null;
  snoozeUntil?: number | null;
  snoozedFor?: number | null;
}
export type ReminderState =
  | { kind: 'due'; at: number; occurrence: number; key: string }
  | { kind: 'snoozed'; at: number; occurrence: number }
  | { kind: 'next'; at: number | null; occurrence: null };
export const REPEATS: Repeat[];
export function validZone(tz: string): boolean;
export function wallClock(epoch: number, tz: string): { y: number; m: number; d: number; h: number; mi: number; s: number; wd: number };
export function zonedEpoch(y: number, m: number, d: number, h: number, mi: number, tz: string): number;
export function parseAt(at: string): { y: number; m: number; d: number; h: number; mi: number } | null;
export function latestOccurrence(r: Recurring, now: number): number | null;
export function nextOccurrence(r: Recurring, after: number): number | null;
export function reminderState(r: Recurring, now: number): ReminderState;
export function reminderOf<T extends Recurring>(el: { type: string; section?: string; content?: unknown; remind?: T | null } | null | undefined): (Recurring & { title?: string; note?: string }) | null;
