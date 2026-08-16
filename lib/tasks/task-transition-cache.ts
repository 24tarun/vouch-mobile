import type { QueryClient, QueryKey } from '@tanstack/react-query';

import type { TaskRowData } from '@/components/TaskRow';
import { TASK_ACTIVE_STATUSES } from '@/lib/constants/task-status';
import { getFutureBoundaryMs } from '@/lib/utils/date-only';
import {
  sortDashboardTasks,
  sortPastTasksLatest,
  type DashboardSortMode,
} from '@/lib/tasks/task-dashboard-sort';
import type { Task, TaskStatus } from '@/lib/types';

type TaskBucketsData = {
  dueSoonTasks: TaskRowData[];
  futureTasks: TaskRowData[];
  pastTasks: TaskRowData[];
  hasMorePast: boolean;
};

export type TaskTransitionCommand =
  | { type: 'complete'; taskId: string; ownerId: string; predictedStatus: 'ACCEPTED' | 'AWAITING_AI' | 'AWAITING_VOUCHER' }
  | { type: 'postpone'; taskId: string; ownerId: string; deadline: string }
  | { type: 'undo-complete'; taskId: string; ownerId: string; restoredStatus: 'ACTIVE' | 'POSTPONED'; restoredVoucherId?: string }
  | { type: 'surrender'; taskId: string; ownerId: string }
  | { type: 'delete'; taskId: string; ownerId: string }
  | { type: 'submit-ai-appeal'; taskId: string; ownerId: string }
  | { type: 'escalate-ai'; taskId: string; ownerId: string; friendId: string; voucherResponseDeadline: string }
  | { type: 'accept-ai-denial'; taskId: string; ownerId: string }
  | { type: 'request-rectification'; taskId: string; ownerId: string }
  | { type: 'cancel-rectification'; taskId: string; ownerId: string; originalStatus: TaskStatus }
  | { type: 'voucher-decision'; taskId: string; ownerId: string; voucherId: string; decision: 'ACCEPT' | 'DENY' }
  | { type: 'rectification-decision'; taskId: string; ownerId: string; voucherId: string; decision: 'APPROVE' | 'DECLINE'; originalStatus: TaskStatus }
  | { type: 'direct-rectification'; taskId: string; ownerId: string; voucherId: string }
  | { type: 'override'; taskId: string; ownerId: string };

export type TaskCommandErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'STALE_STATUS'
  | 'DEADLINE_PASSED'
  | 'PROOF_REQUIRED'
  | 'INCOMPLETE_SUBTASKS'
  | 'POSTPONE_USED'
  | 'INVALID_DEADLINE'
  | 'QUOTA_EXHAUSTED'
  | 'QUEUE_FAILED';

export type TaskCommandResult =
  | {
      success: true;
      task: Task | null;
      deletedTaskId?: string;
      fromStatus: TaskStatus;
      toStatus: TaskStatus | null;
    }
  | { success: false; code: TaskCommandErrorCode; message: string };

export type TaskCacheSnapshot = [QueryKey, unknown][];

const FINAL_PROOF_CLEARING_STATUSES = new Set<TaskStatus>([
  'ACCEPTED', 'AUTO_ACCEPTED', 'AI_ACCEPTED', 'DENIED', 'MISSED',
  'SURRENDERED', 'RECTIFIED', 'SETTLED',
]);

function commandPatch(command: TaskTransitionCommand): {
  status?: TaskStatus;
  deleted?: boolean;
  patch?: Partial<Task>;
  removeFriendQueueUserId?: string;
  removeRectificationQueueUserId?: string;
} {
  switch (command.type) {
    case 'complete':
      return { status: command.predictedStatus };
    case 'postpone':
      return { status: 'POSTPONED', patch: { deadline: command.deadline, postponed_at: new Date().toISOString() } as Partial<Task> };
    case 'undo-complete':
      return {
        status: command.restoredStatus,
        patch: {
          marked_completed_at: null,
          voucher_response_deadline: null,
          ...(command.restoredVoucherId ? { voucher_id: command.restoredVoucherId, ai_escalated_from: false } : {}),
        } as Partial<Task>,
      };
    case 'surrender': return { status: 'SURRENDERED' };
    case 'delete': return { deleted: true };
    case 'submit-ai-appeal': return { status: 'AWAITING_AI' };
    case 'escalate-ai':
      return {
        status: 'AWAITING_VOUCHER',
        patch: {
          voucher_id: command.friendId,
          ai_escalated_from: true,
          voucher_response_deadline: command.voucherResponseDeadline,
        } as Partial<Task>,
      };
    case 'accept-ai-denial': return { status: 'DENIED' };
    case 'request-rectification': return { status: 'AWAITING_RECTIFICATION' };
    case 'cancel-rectification': return { status: command.originalStatus };
    case 'voucher-decision':
      return {
        status: command.decision === 'ACCEPT' ? 'ACCEPTED' : 'DENIED',
        removeFriendQueueUserId: command.voucherId,
      };
    case 'rectification-decision':
      return {
        status: command.decision === 'APPROVE' ? 'RECTIFIED' : command.originalStatus,
        removeRectificationQueueUserId: command.voucherId,
      };
    case 'direct-rectification':
      return { status: 'RECTIFIED', removeRectificationQueueUserId: command.voucherId };
    case 'override': return { status: 'SETTLED' };
  }
}

function mergeTaskRow(row: TaskRowData, status: TaskStatus, patch: Partial<Task>): TaskRowData {
  return {
    ...row,
    ...patch,
    status,
    updated_at: new Date().toISOString(),
  } as TaskRowData;
}

function patchTaskBuckets(
  current: TaskBucketsData | undefined,
  taskId: string,
  status: TaskStatus | undefined,
  patch: Partial<Task>,
  deleted: boolean,
  sortMode: DashboardSortMode,
): TaskBucketsData | undefined {
  if (!current) return current;
  const existing = current.dueSoonTasks.find((task) => task.id === taskId)
    ?? current.futureTasks.find((task) => task.id === taskId)
    ?? current.pastTasks.find((task) => task.id === taskId);
  const dueSoonTasks = current.dueSoonTasks.filter((task) => task.id !== taskId);
  const futureTasks = current.futureTasks.filter((task) => task.id !== taskId);
  const pastTasks = current.pastTasks.filter((task) => task.id !== taskId);
  if (deleted || !existing || !status) return { ...current, dueSoonTasks, futureTasks, pastTasks };

  const next = mergeTaskRow(existing, status, patch);
  if (TASK_ACTIVE_STATUSES.includes(status)) {
    const deadlineMs = Date.parse(next.deadline);
    const isDueSoon = Number.isNaN(deadlineMs) || deadlineMs < getFutureBoundaryMs();
    return {
      ...current,
      dueSoonTasks: sortDashboardTasks(isDueSoon ? [...dueSoonTasks, next] : dueSoonTasks, sortMode),
      futureTasks: sortDashboardTasks(isDueSoon ? futureTasks : [...futureTasks, next], sortMode),
      pastTasks,
    };
  }
  return { ...current, dueSoonTasks, futureTasks, pastTasks: sortPastTasksLatest([next, ...pastTasks]) };
}

export function snapshotTaskTransitionCaches(
  queryClient: QueryClient,
  command: TaskTransitionCommand,
): TaskCacheSnapshot {
  const prefixes: QueryKey[] = [
    ['task-lists', command.ownerId],
    ['task-detail', command.taskId],
    ...(command.type === 'voucher-decision' ? [['friend-queue', command.voucherId] as QueryKey] : []),
    ...(
      command.type === 'rectification-decision' || command.type === 'direct-rectification'
        ? [['rectification-queue', command.voucherId] as QueryKey]
        : []
    ),
  ];
  return prefixes.flatMap((queryKey) => queryClient.getQueriesData({ queryKey }));
}

export function restoreTaskTransitionCaches(queryClient: QueryClient, snapshot: TaskCacheSnapshot): void {
  for (const [queryKey, data] of snapshot) queryClient.setQueryData(queryKey, data);
}

export function applyTaskTransitionToCaches(queryClient: QueryClient, command: TaskTransitionCommand): void {
  const predicted = commandPatch(command);
  const status = predicted.status;
  const patch = predicted.patch ?? {};

  for (const [queryKey, current] of queryClient.getQueriesData<TaskBucketsData>({
    queryKey: ['task-lists', command.ownerId],
  })) {
    const sortMode = (queryKey[2] ?? 'deadline_asc') as DashboardSortMode;
    queryClient.setQueryData(
      queryKey,
      patchTaskBuckets(current, command.taskId, status, patch, Boolean(predicted.deleted), sortMode),
    );
  }

  queryClient.setQueryData(['task-detail', command.taskId], (current: any) => {
    if (!current) return current;
    if (predicted.deleted) return { ...current, task: null, proof: null, reminders: [] };
    const clearsProof = status ? FINAL_PROOF_CLEARING_STATUSES.has(status) : false;
    return {
      ...current,
      task: current.task ? {
        ...current.task,
        ...patch,
        ...(status ? { status } : {}),
        ...(clearsProof ? {
          has_proof: false,
          proof_request_open: false,
          proof_requested_at: null,
          proof_requested_by: null,
        } : {}),
        updated_at: new Date().toISOString(),
      } : current.task,
      ...(clearsProof ? { proof: null, reminders: [] } : {}),
    };
  });

  if (predicted.removeFriendQueueUserId) {
    queryClient.setQueryData(
      ['friend-queue', predicted.removeFriendQueueUserId],
      (current: any[] | undefined) => current?.filter((task) => task.id !== command.taskId) ?? current,
    );
  }
  if (predicted.removeRectificationQueueUserId) {
    queryClient.setQueryData(
      ['rectification-queue', predicted.removeRectificationQueueUserId],
      (current: any[] | undefined) => current?.filter((request) => request.task_id !== command.taskId) ?? current,
    );
  }
}

export function mergeAuthoritativeTaskIntoCaches(
  queryClient: QueryClient,
  ownerId: string,
  task: Task,
): void {
  const synthetic: TaskTransitionCommand = TASK_ACTIVE_STATUSES.includes(task.status)
    ? {
        type: 'undo-complete',
        taskId: task.id,
        ownerId,
        restoredStatus: task.status as 'ACTIVE' | 'POSTPONED',
      }
    : { type: 'complete', taskId: task.id, ownerId, predictedStatus: task.status as any };
  applyTaskTransitionToCaches(queryClient, synthetic);
  queryClient.setQueryData(['task-detail', task.id], (current: any) => current ? {
    ...current,
    task: current.task ? { ...current.task, ...task } : task,
  } : current);
}
