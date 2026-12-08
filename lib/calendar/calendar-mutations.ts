import { supabase } from '@/lib/supabase';
import { syncGoogleCalendarTaskAfterReschedule } from '@/lib/google-calendar-mobile-sync';
import { CALENDAR_COLOR_OPTIONS, isOpenTaskStatus } from '@/lib/calendar/calendar-model';

/**
 * Calendar writes, mirroring vouch-web's src/lib/calendar/service.ts. Row-level
 * security limits every write to the signed-in user's own rows; the checks
 * here give friendly errors before the database triggers reject a change.
 */

export interface CalendarMutationResult {
  error?: string;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export function validateEventRange(startMs: number, endMs: number): string | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 'Invalid event time.';
  if (startMs % MINUTE_MS || endMs % MINUTE_MS) return 'Event times must align to whole minutes.';
  if (endMs - startMs < MINUTE_MS) return 'An event must last at least one minute.';
  return null;
}

export function validateBlockRange(startMs: number, endMs: number, deadlineMs: number): string | null {
  const rangeError = validateEventRange(startMs, endMs);
  if (rangeError) return rangeError;
  if (endMs - startMs > DAY_MS) return 'A block cannot be longer than 24 hours.';
  if (Number.isFinite(deadlineMs) && endMs > deadlineMs) return 'A block cannot end after the task deadline.';
  return null;
}

function isValidColor(color: string | null): boolean {
  return color === null || CALENDAR_COLOR_OPTIONS.some((option) => option.name === color);
}

async function currentUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** Change a task's event range only; its accountability deadline and state stay intact. */
export async function updateEventRange(taskId: string, startMs: number, endMs: number): Promise<CalendarMutationResult> {
  const rangeError = validateEventRange(startMs, endMs);
  if (rangeError) return { error: rangeError };
  const userId = await currentUserId();
  if (!userId) return { error: 'Please sign in again and retry.' };

  const { data: event, error: readError } = await supabase.from('tasks')
    .select('id, status, is_strict, deadline, event_end_at, google_sync_for_task')
    .eq('id', taskId).eq('user_id', userId).maybeSingle();
  if (readError || !event) return { error: readError?.message || 'Event not found.' };
  if (!isOpenTaskStatus(event.status)) return { error: 'Only active events can be rescheduled.' };
  if (event.is_strict) return { error: 'Strict events are locked.' };
  const limit = Math.max(Date.parse(event.deadline), Date.parse(event.event_end_at));
  if (endMs > limit) return { error: 'Postpone the accountability deadline before moving this event later.' };

  const times = { event_start_at: new Date(startMs).toISOString(), event_end_at: new Date(endMs).toISOString() };
  const values = event.google_sync_for_task
    ? { ...times, google_event_start_at: times.event_start_at, google_event_end_at: times.event_end_at }
    : times;
  // Guard on the fields read above so a concurrent change isn't silently overwritten.
  const { data, error } = await supabase.from('tasks').update(values)
    .eq('id', taskId).eq('user_id', userId)
    .eq('status', event.status).eq('deadline', event.deadline).eq('is_strict', false)
    .select('id').maybeSingle();
  if (error || !data) return { error: error?.message || 'The event changed. Refresh and try again.' };

  if (event.google_sync_for_task) void syncGoogleCalendarTaskAfterReschedule(taskId);
  return {};
}

export async function setEventColor(taskId: string, color: string | null): Promise<CalendarMutationResult> {
  if (!isValidColor(color)) return { error: 'Invalid color.' };
  const userId = await currentUserId();
  if (!userId) return { error: 'Please sign in again and retry.' };
  const { data, error } = await supabase.from('tasks').update({ event_color: color })
    .eq('id', taskId).eq('user_id', userId).select('id').maybeSingle();
  if (error || !data) return { error: error?.message || 'Event not found.' };
  return {};
}

export async function updateBlockRange(blockId: string, startMs: number, endMs: number): Promise<CalendarMutationResult> {
  const userId = await currentUserId();
  if (!userId) return { error: 'Please sign in again and retry.' };
  const { data: block } = await supabase.from('task_time_blocks')
    .select('id, task_id').eq('id', blockId).eq('user_id', userId).maybeSingle();
  if (!block?.task_id) return { error: 'Block not found.' };
  const { data: task } = await supabase.from('tasks')
    .select('status, deadline').eq('id', block.task_id).eq('user_id', userId).maybeSingle();
  if (!task) return { error: 'Task not found.' };
  if (!isOpenTaskStatus(task.status)) return { error: 'Blocks can only be planned for active tasks.' };
  const rangeError = validateBlockRange(startMs, endMs, Date.parse(task.deadline));
  if (rangeError) return { error: rangeError };

  const { error } = await supabase.from('task_time_blocks')
    .update({ start_at: new Date(startMs).toISOString(), end_at: new Date(endMs).toISOString() })
    .eq('id', blockId).eq('user_id', userId);
  return error ? { error: error.message || 'Could not move block.' } : {};
}

export async function setBlockColor(blockId: string, color: string | null): Promise<CalendarMutationResult> {
  if (!isValidColor(color)) return { error: 'Invalid color.' };
  const userId = await currentUserId();
  if (!userId) return { error: 'Please sign in again and retry.' };
  const { data, error } = await supabase.from('task_time_blocks').update({ color })
    .eq('id', blockId).eq('user_id', userId).select('id').maybeSingle();
  if (error || !data) return { error: error?.message || 'Could not update color.' };
  return {};
}

export async function deleteBlock(blockId: string): Promise<CalendarMutationResult> {
  const userId = await currentUserId();
  if (!userId) return { error: 'Please sign in again and retry.' };
  const { data, error } = await supabase.from('task_time_blocks').delete()
    .eq('id', blockId).eq('user_id', userId).select('id');
  if (error) return { error: error.message || 'Could not delete block.' };
  if (!data || data.length === 0) return { error: 'Block not found.' };
  return {};
}
