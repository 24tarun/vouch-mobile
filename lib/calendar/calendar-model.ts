export interface CalendarTaskRow {
  id: string;
  title: string;
  status: string;
  deadline: string;
  event_start_at: string | null;
  event_end_at: string | null;
  event_color: string | null;
  is_strict: boolean | null;
  google_sync_for_task: boolean | null;
  postponed_at: string | null;
}

export interface CalendarBlockRow {
  id: string;
  task_id: string | null;
  start_at: string;
  end_at: string;
  color: string | null;
}

export interface CalendarItem {
  key: string;
  taskId: string | null;
  title: string;
  status: string;
  startMs: number;
  endMs: number;
  color: string;
  /** Deadline-only records occupy a single minute; render them as a compact chip. */
  isPin: boolean;
  isBlock: boolean;
  /** Stored colour name (null = default), as saved in event_color / task_time_blocks.color. */
  colorName: string | null;
  /** Row id in task_time_blocks for blocks; null for a task's own event range. */
  blockId: string | null;
  deadlineMs: number;
  /** Latest an event/block may end: the later of its deadline and current event end. */
  moveLimitMs: number;
  /** Why this can't be moved/resized, or null when it can. */
  moveLockReason: string | null;
  /** Why a deadline pin can't be dragged to postpone, or null when it can. */
  pinLockReason: string | null;
}

const DEADLINE_GRACE_MS = 60 * 1000;

export function isOpenTaskStatus(status: string): boolean {
  return status === 'ACTIVE' || status === 'POSTPONED';
}

/** Mirrors vouch-web: only open, non-strict tasks whose deadline is ahead can be rescheduled. */
export function moveLockReason(task: Pick<CalendarTaskRow, 'status' | 'is_strict' | 'deadline'>, nowMs: number): string | null {
  if (!isOpenTaskStatus(task.status)) return 'Task is no longer active';
  if (task.is_strict) return 'Strict events are locked';
  if (Date.parse(task.deadline) <= nowMs) return 'Deadline has passed';
  return null;
}

/** Mirrors vouch-web getPinLockReason: dragging a deadline pin postpones the task (once). */
export function pinLockReason(task: CalendarTaskRow, nowMs: number): string | null {
  if (task.status !== 'ACTIVE') return task.status === 'POSTPONED' ? 'Already postponed once' : 'Task is no longer active';
  if (task.postponed_at) return 'Already postponed once';
  if (task.google_sync_for_task || task.is_strict) return task.is_strict ? 'Strict tasks are locked' : 'Events are locked';
  if (Date.parse(task.deadline) + DEADLINE_GRACE_MS <= nowMs) return 'Deadline has passed';
  return null;
}

/** Calendar colour palette shared with vouch-web; "blue" is stored as null (the default). */
export const CALENDAR_COLOR_OPTIONS = [
  { name: 'blue', hex: '#2563EB' },
  { name: 'red', hex: '#DC2626' },
  { name: 'yellow', hex: '#FBBF24' },
  { name: 'green', hex: '#34D399' },
  { name: 'purple', hex: '#A78BFA' },
  { name: 'orange', hex: '#FB923C' },
  { name: 'brown', hex: '#B98968' },
  { name: 'pink', hex: '#F472B6' },
] as const;

export function startOfLocalDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function addLocalDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function startOfWeekMonday(date: Date): Date {
  const day = startOfLocalDay(date);
  return addLocalDays(day, -((day.getDay() + 6) % 7));
}

export function isSameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function minutesIntoDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
}

const EVENT_COLORS: Record<string, string> = {
  blue: '#2563EB',
  red: '#DC2626',
  yellow: '#FBBF24',
  green: '#34D399',
  purple: '#A78BFA',
  orange: '#FB923C',
  brown: '#B98968',
  pink: '#F472B6',
  teal: '#2DD4BF',
  slate: '#94A3B8',
};

export function statusFillColor(status: string): string {
  switch (status) {
    case 'ACTIVE':
    case 'ESCALATED':
      return '#60A5FA';
    case 'POSTPONED':
      return '#66A3FF';
    case 'MARKED_COMPLETE':
    case 'ACCEPTED':
    case 'AUTO_ACCEPTED':
    case 'AI_ACCEPTED':
      return '#34D399';
    case 'AWAITING_VOUCHER':
    case 'AWAITING_AI':
      return '#FBBF24';
    case 'AWAITING_USER':
    case 'RECTIFIED':
      return '#FB923C';
    case 'AWAITING_RECTIFICATION':
      return '#A78BFA';
    case 'SETTLED':
      return '#E879F9';
    case 'AI_DENIED':
    case 'DENIED':
    case 'MISSED':
    case 'SURRENDERED':
      return '#EF4444';
    default:
      return '#94A3B8';
  }
}

export function eventFillColor(color: string | null | undefined, status: string): string {
  return (color && EVENT_COLORS[color]) || statusFillColor(status);
}

/** Text colour that stays legible on the given fill. */
export function eventTextColor(fill: string): string {
  return fill === EVENT_COLORS.blue || fill === EVENT_COLORS.red ? '#FFFFFF' : '#0B1220';
}

function eventRangeMs(task: CalendarTaskRow): { startMs: number; endMs: number } | null {
  const start = task.event_start_at ? Date.parse(task.event_start_at) : NaN;
  const end = task.event_end_at ? Date.parse(task.event_end_at) : NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) return { startMs: start, endMs: end };
  const deadline = Date.parse(task.deadline);
  if (!Number.isFinite(deadline)) return null;
  const minute = Math.floor(deadline / 60_000) * 60_000;
  return { startMs: minute, endMs: minute + 60_000 };
}

export function buildCalendarItems(tasks: CalendarTaskRow[], blocks: CalendarBlockRow[], nowMs: number = Date.now()): CalendarItem[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const items: CalendarItem[] = [];
  for (const task of tasks) {
    const range = eventRangeMs(task);
    if (!range) continue;
    items.push({
      key: `task:${task.id}`,
      taskId: task.id,
      title: task.title,
      status: task.status,
      startMs: range.startMs,
      endMs: range.endMs,
      color: eventFillColor(task.event_color, task.status),
      isPin: range.endMs - range.startMs <= 60_000,
      isBlock: false,
      colorName: task.event_color,
      blockId: null,
      deadlineMs: Date.parse(task.deadline),
      moveLimitMs: Math.max(Date.parse(task.deadline), range.endMs),
      moveLockReason: moveLockReason(task, nowMs),
      pinLockReason: pinLockReason(task, nowMs),
    });
  }
  for (const block of blocks) {
    const startMs = Date.parse(block.start_at);
    const endMs = Date.parse(block.end_at);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    const task = block.task_id ? byId.get(block.task_id) : undefined;
    items.push({
      key: `block:${block.id}`,
      taskId: block.task_id,
      title: task?.title ?? 'Time block',
      status: task?.status ?? 'ACTIVE',
      startMs,
      endMs,
      color: eventFillColor(block.color, task?.status ?? 'ACTIVE'),
      isPin: false,
      isBlock: true,
      colorName: block.color,
      blockId: block.id,
      deadlineMs: task ? Date.parse(task.deadline) : Number.POSITIVE_INFINITY,
      moveLimitMs: task ? Date.parse(task.deadline) : Number.POSITIVE_INFINITY,
      moveLockReason: task ? moveLockReason(task, nowMs) : 'Task not found',
      pinLockReason: 'Time blocks have no deadline',
    });
  }
  return items;
}

export interface DaySegment {
  item: CalendarItem;
  /** Minutes from local midnight, clipped to the day. */
  startMin: number;
  endMin: number;
  column: number;
  columns: number;
}

/** Clip items to one local day and assign side-by-side columns for overlaps. */
export function layoutDay(items: CalendarItem[], day: Date, minPinMinutes: number): DaySegment[] {
  const dayStart = startOfLocalDay(day).getTime();
  const dayEnd = addLocalDays(startOfLocalDay(day), 1).getTime();
  const clipped = items
    .filter((item) => item.startMs < dayEnd && item.endMs > dayStart)
    .map((item) => {
      const startMin = (Math.max(item.startMs, dayStart) - dayStart) / 60_000;
      let endMin = (Math.min(item.endMs, dayEnd) - dayStart) / 60_000;
      if (item.isPin) endMin = Math.min(24 * 60, startMin + minPinMinutes);
      return { item, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.item.key.localeCompare(b.item.key));

  const result: DaySegment[] = [];
  let cluster: DaySegment[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const columns = Math.max(1, columnEnds.length);
    for (const seg of cluster) seg.columns = columns;
    result.push(...cluster);
    cluster = [];
    columnEnds = [];
  };
  for (const entry of clipped) {
    if (entry.startMin >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    let column = columnEnds.findIndex((end) => end <= entry.startMin);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(entry.endMin);
    } else {
      columnEnds[column] = entry.endMin;
    }
    cluster.push({ ...entry, column, columns: 1 });
    clusterEnd = Math.max(clusterEnd, entry.endMin);
  }
  flush();
  return result;
}
