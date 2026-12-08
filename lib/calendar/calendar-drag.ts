import { addLocalDays, startOfLocalDay, type CalendarItem } from '@/lib/calendar/calendar-model';

/** Drags snap to quarter hours, like vouch-web. */
export const SNAP_MINUTES = 15;
const SNAP_MS = SNAP_MINUTES * 60_000;

export function shiftMs(ms: number, days: number, minutes: number): number {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime() + minutes * 60_000;
}

function isSameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export interface DragPreview {
  startMs: number;
  endMs: number;
  /** Why dropping here would be rejected, or null when the drop is valid. */
  error: string | null;
}

export function snapDelta(pixels: number, pixelsPerUnit: number): number {
  return pixelsPerUnit > 0 ? Math.round(pixels / pixelsPerUnit) : 0;
}

export function previewMove(item: CalendarItem, deltaDays: number, deltaSlots: number): DragPreview {
  const startMs = shiftMs(item.startMs, deltaDays, deltaSlots * SNAP_MINUTES);
  const endMs = shiftMs(item.endMs, deltaDays, deltaSlots * SNAP_MINUTES);
  let error: string | null = null;
  if (endMs > item.moveLimitMs) {
    error = item.isBlock ? 'A block cannot end after the task deadline.' : 'Postpone the deadline before moving this event later.';
  } else if (!isSameLocalDay(startMs, endMs - 1)) {
    error = "Events can't cross midnight.";
  }
  return { startMs, endMs, error };
}

export function previewResize(item: CalendarItem, deltaSlots: number): DragPreview {
  const nextMidnight = addLocalDays(startOfLocalDay(new Date(item.startMs)), 1).getTime();
  const maxEnd = Math.max(item.endMs, Math.min(nextMidnight, item.moveLimitMs));
  const minEnd = item.startMs + SNAP_MS;
  const wanted = item.endMs + deltaSlots * SNAP_MS;
  const endMs = Math.min(maxEnd, Math.max(minEnd, wanted));
  return { startMs: item.startMs, endMs, error: wanted > maxEnd && maxEnd === item.moveLimitMs ? 'Deadline' : null };
}

export function previewPin(item: CalendarItem, deltaDays: number, deltaSlots: number, nowMs: number = Date.now()): DragPreview {
  const target = shiftMs(item.deadlineMs, deltaDays, deltaSlots * SNAP_MINUTES);
  return { startMs: target, endMs: target + 60_000, error: target <= nowMs ? 'New deadline must be in the future.' : null };
}

/** Selection made by press-and-hold on empty grid; a hold without dragging gives one hour. */
export function selectionRange(day: Date, anchorMinute: number, currentMinute: number, moved: boolean): { startMs: number; endMs: number } {
  const snap = (minute: number) => Math.max(0, Math.min(24 * 60 - SNAP_MINUTES, Math.floor(minute / SNAP_MINUTES) * SNAP_MINUTES));
  const a = snap(anchorMinute);
  const b = snap(currentMinute);
  const startMinute = moved ? Math.min(a, b) : a;
  const endMinute = moved ? Math.max(a, b) + SNAP_MINUTES : Math.min(24 * 60, a + 60);
  const base = startOfLocalDay(day).getTime();
  return { startMs: base + startMinute * 60_000, endMs: base + endMinute * 60_000 };
}
