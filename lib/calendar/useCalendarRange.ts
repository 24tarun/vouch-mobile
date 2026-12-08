import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeInvalidation } from '@/lib/query/useRealtimeInvalidation';
import {
  addLocalDays,
  buildCalendarItems,
  startOfWeekMonday,
  type CalendarBlockRow,
  type CalendarItem,
  type CalendarTaskRow,
} from '@/lib/calendar/calendar-model';

export const CALENDAR_TASK_COLUMNS = 'id, title, status, deadline, event_start_at, event_end_at, event_color, is_strict, google_sync_for_task, postponed_at';
const BLOCK_COLUMNS = 'id, task_id, start_at, end_at, color';

export const calendarQueryKey = (userId: string | null) => ['calendar-range', userId] as const;

async function fetchCalendarWeek(userId: string, startIso: string, endIso: string, signal?: AbortSignal): Promise<CalendarItem[]> {
  const [tasksResult, blocksResult] = await Promise.all([
    supabase.from('tasks').select(CALENDAR_TASK_COLUMNS)
      .eq('user_id', userId)
      .neq('status', 'DELETED')
      .lt('event_start_at', endIso)
      .gt('event_end_at', startIso)
      .limit(1000)
      .abortSignal(signal as AbortSignal),
    supabase.from('task_time_blocks').select(BLOCK_COLUMNS)
      .eq('user_id', userId)
      .lt('start_at', endIso)
      .gt('end_at', startIso)
      .limit(1000)
      .abortSignal(signal as AbortSignal),
  ]);
  if (tasksResult.error) throw tasksResult.error;
  if (blocksResult.error) throw blocksResult.error;

  const tasks = (tasksResult.data ?? []) as CalendarTaskRow[];
  const blocks = (blocksResult.data ?? []) as CalendarBlockRow[];

  // Blocks can belong to tasks whose own event range sits outside this week;
  // fetch those only to title the blocks, not to render them as events.
  const known = new Set(tasks.map((task) => task.id));
  const missing = [...new Set(blocks.map((b) => b.task_id).filter((id): id is string => !!id && !known.has(id)))];
  let owners: CalendarTaskRow[] = [];
  if (missing.length > 0) {
    const { data } = await supabase.from('tasks').select(CALENDAR_TASK_COLUMNS).eq('user_id', userId).in('id', missing);
    owners = (data ?? []) as CalendarTaskRow[];
  }
  const events = buildCalendarItems(tasks, []);
  const blockItems = buildCalendarItems([...tasks, ...owners], blocks).filter((item) => item.isBlock);
  return [...events, ...blockItems];
}

/**
 * Loads every week overlapping `spanDays` from `firstVisibleDay`, plus one week
 * either side. Each week is its own cached query, so scrolling only fetches
 * weeks it hasn't seen.
 */
export function useCalendarWindow(firstVisibleDay: Date, spanDays: number): { items: CalendarItem[]; error: string | null } {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const weekStartMs = startOfWeekMonday(firstVisibleDay).getTime();

  const weekCount = Math.ceil(spanDays / 7) + 2;
  const weekStarts = useMemo(() => {
    const base = new Date(weekStartMs);
    return Array.from({ length: weekCount }, (_, offset) => addLocalDays(base, (offset - 1) * 7));
  }, [weekStartMs, weekCount]);

  const results = useQueries({
    queries: weekStarts.map((start) => {
      const startIso = start.toISOString();
      const endIso = addLocalDays(start, 7).toISOString();
      return {
        queryKey: [...calendarQueryKey(userId), startIso],
        queryFn: ({ signal }: { signal?: AbortSignal }) => fetchCalendarWeek(userId!, startIso, endIso, signal),
        enabled: Boolean(userId),
        staleTime: 30_000,
      };
    }),
  });

  useRealtimeInvalidation({
    channelName: `calendar:${userId ?? 'anon'}`,
    enabled: Boolean(userId),
    subscriptions: [
      { table: 'tasks', filter: `user_id=eq.${userId}` },
      { table: 'task_time_blocks', filter: `user_id=eq.${userId}` },
    ],
    invalidateKeys: [calendarQueryKey(userId)],
  });

  const dataSignature = results.map((result) => result.dataUpdatedAt).join('|');
  const items = useMemo(() => {
    const byKey = new Map<string, CalendarItem>();
    for (const result of results) {
      for (const item of result.data ?? []) byKey.set(item.key, item);
    }
    return [...byKey.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataSignature]);

  const firstError = results.find((result) => result.error)?.error as Error | undefined;
  return { items, error: firstError ? firstError.message || 'Could not load calendar.' : null };
}
