import { supabase } from '@/lib/supabase';
import { AI_PROFILE_ID } from '@/lib/constants/ai-profile';
import { parseTaskTitleAndSubtasks } from '@/lib/task-title-parser';
import { resolveUserClientInstanceId } from '@/lib/user-client-instance';
import { updateEventRange, validateEventRange } from '@/lib/calendar/calendar-mutations';

/** Same cap as vouch-web's MAX_SUBTASKS_PER_TASK. */
export const MAX_CALENDAR_SUBTASKS = 20;
const DEFAULT_FAILURE_COST_CENTS = 100;

export interface CalendarTaskInput {
  title: string;
  subtasks: string[];
  deadlineMs: number;
  startMs: number;
  endMs: number;
}

export interface CalendarTaskResult {
  taskId?: string;
  error?: string;
}

/** Deadline offered for a new calendar task: 23:59 on the slot's day, and at least an hour from now. */
export function defaultCalendarDeadline(endMs: number, nowMs: number = Date.now()): Date {
  const dayEnd = new Date(endMs - 1);
  dayEnd.setHours(23, 59, 0, 0);
  const candidate = new Date(Math.max(dayEnd.getTime(), endMs, nowMs + 60 * 60 * 1000));
  candidate.setSeconds(0, 0);
  return candidate;
}

export function validateCalendarTaskInput(input: CalendarTaskInput, nowMs: number = Date.now()): string | null {
  if (!input.title.trim()) return 'Add a title.';
  const rangeError = validateEventRange(input.startMs, input.endMs);
  if (rangeError) return rangeError;
  if (!Number.isFinite(input.deadlineMs) || input.deadlineMs <= nowMs || input.deadlineMs < input.endMs) {
    return 'Choose a future deadline at or after this block ends.';
  }
  return null;
}

/**
 * Create a task straight from a calendar slot, mirroring vouch-web's
 * createTaskSimple: the profile's default voucher (if still a friend, else
 * yourself), default failure cost and default deadline reminders, then the
 * slot as its event range.
 */
export async function createCalendarTask(input: CalendarTaskInput): Promise<CalendarTaskResult> {
  const parsed = parseTaskTitleAndSubtasks(input.title);
  const title = parsed.title.trim();
  const subtasks = [...parsed.subtasks, ...input.subtasks.map((value) => value.trim()).filter(Boolean)];
  const inputError = validateCalendarTaskInput({ ...input, title });
  if (inputError) return { error: inputError };
  if (subtasks.length > MAX_CALENDAR_SUBTASKS) return { error: `A task can have at most ${MAX_CALENDAR_SUBTASKS} subtasks.` };

  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return { error: 'Please sign in again and retry.' };

  const [{ data: profile }, { data: friendships }] = await Promise.all([
    supabase.from('profiles')
      .select('default_voucher_id, default_failure_cost_cents, deadline_one_hour_warning_enabled, deadline_final_warning_enabled, deadline_due_warning_enabled')
      .eq('id', userId).maybeSingle(),
    supabase.from('friendships').select('friend_id').eq('user_id', userId),
  ]);
  const friendIds = new Set((friendships ?? []).map((row: { friend_id: string }) => row.friend_id));
  const preferred = profile?.default_voucher_id as string | null | undefined;
  const voucherId = preferred && (preferred === userId || friendIds.has(preferred)) ? preferred : userId;
  const failureCostCents = (profile?.default_failure_cost_cents as number | null | undefined) ?? DEFAULT_FAILURE_COST_CENTS;

  const nowMs = Date.now();
  const deadline = new Date(input.deadlineMs);
  const presets = [
    { enabled: profile?.deadline_one_hour_warning_enabled ?? true, offsetMs: 60 * 60 * 1000, source: 'DEFAULT_DEADLINE_1H' },
    { enabled: profile?.deadline_final_warning_enabled ?? true, offsetMs: 10 * 60 * 1000, source: 'DEFAULT_DEADLINE_10M' },
  ].filter((preset) => preset.enabled && input.deadlineMs - preset.offsetMs > nowMs);

  const { data, error } = await (supabase.rpc('create_task_atomic', {
    p_voucher_id: voucherId,
    p_title: title,
    p_creation_input: input.title,
    p_description: null,
    p_failure_cost_cents: failureCostCents,
    p_required_pomo_minutes: null,
    p_requires_proof: voucherId === AI_PROFILE_ID,
    p_deadline: deadline.toISOString(),
    p_start_at: null,
    p_is_strict: false,
    p_google_sync_for_task: false,
    p_google_event_start_at: null,
    p_google_event_end_at: null,
    p_google_event_color_id: null,
    p_created_by_user_client_instance_id: await resolveUserClientInstanceId(userId),
    p_subtasks: subtasks,
    p_reminder_at: presets.map((preset) => new Date(input.deadlineMs - preset.offsetMs).toISOString()),
    p_reminder_sources: presets.map((preset) => preset.source),
    p_reminder_alarm_enabled: presets.map(() => false),
    p_recurrence_type: null,
    p_recurrence_interval: null,
    p_recurrence_days: null,
    p_recurrence_timezone: null,
    p_recurrence_time_of_day: null,
    p_time_bound_for_rule: false,
    p_window_start_offset_minutes: null,
    p_google_event_duration_minutes: null,
    p_last_generated_date: null,
    p_manual_reminder_offsets_ms: [],
  } as any) as any);
  const created = Array.isArray(data) ? data[0] : data;
  const taskId = created?.task_id as string | undefined;
  if (error || !taskId) return { error: error?.message ?? 'Could not create task.' };

  // The "due now" reminder is added outside the atomic create, as the task creator does.
  if ((profile?.deadline_due_warning_enabled ?? true) && input.deadlineMs > nowMs) {
    await supabase.from('task_reminders').upsert({
      parent_task_id: taskId,
      user_id: userId,
      reminder_at: deadline.toISOString(),
      source: 'DEFAULT_DEADLINE_DUE',
      alarm_enabled: false,
      notified_at: null,
    } as any, { onConflict: 'parent_task_id,reminder_at', ignoreDuplicates: true });
  }

  const placed = await updateEventRange(taskId, input.startMs, input.endMs);
  if (placed.error) return { taskId, error: `Task created, but not placed on the calendar: ${placed.error}` };
  return { taskId };
}
