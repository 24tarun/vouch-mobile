import type { ImagePickerAsset } from 'expo-image-picker';
import { supabase } from '@/lib/supabase';
import { cancelLocalReminderNotificationsForTaskAsync } from '@/lib/notifications';
import { postponeTask } from '@/lib/task-postpone';
import {
  completeAndQueueTaskCommand,
  purgeTaskProofForFinalState,
  submitAndQueueAiAppealCommand,
  uploadTaskProofAsset,
} from '@/lib/task-proof-upload';
import { resolveUserClientInstanceId } from '@/lib/user-client-instance';
import { TASK_DELETE_WINDOW_MS } from '@/lib/constants/timings';
import { deleteWithGroupLinksDetached } from '@/lib/tasks/task-group-link-deletion';
import type { Task, TaskStatus } from '@/lib/types';
import type { TaskCommandErrorCode, TaskCommandResult } from '@/lib/tasks/task-transition-cache';

export interface TaskMutationResult {
  success: boolean;
  userId?: string;
  error?: string;
  errorCode?: TaskCommandErrorCode;
  warningMessage?: string;
  recurrenceRuleId?: string;
  pausedAt?: string | null;
  stateChanged?: boolean;
  task?: Task | null;
  fromStatus?: TaskStatus;
  toStatus?: TaskStatus | null;
  deletedTaskId?: string;
}

interface PausedRecurrenceSettingsPatch {
  timeOfDay?: string;
  failureCostCents?: number;
  voucherId?: string;
  requiresProof?: boolean;
}

export interface PausedRecurrenceSettings {
  recurrenceRuleId: string;
  timeOfDay: string;
  failureCostCents: number;
  voucherId: string;
  requiresProof: boolean;
  updatedAt: string;
}

export function isTaskWithinDeleteWindow(createdAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  const createdAtMs = createdAt ? new Date(createdAt).getTime() : NaN;
  return Number.isFinite(createdAtMs) && (nowMs - createdAtMs) < TASK_DELETE_WINDOW_MS;
}

async function getAuthenticatedUserId(): Promise<string | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user?.id ?? null;
}

function parseCommandResult(
  data: unknown,
  error: { message?: string } | null,
  userId: string,
): TaskMutationResult {
  if (error) return { success: false, userId, error: error.message ?? 'Could not update task.' };
  const result = data as TaskCommandResult | null;
  if (!result?.success) {
    return {
      success: false,
      userId,
      errorCode: result?.code,
      error: result?.message ?? 'Could not update task.',
    };
  }
  return {
    success: true,
    userId,
    task: result.task,
    fromStatus: result.fromStatus,
    toStatus: result.toStatus,
    deletedTaskId: result.deletedTaskId,
  };
}

/**
 * @param actionAt When the user actually pressed Complete. Pass this from the
 *   press handler, not from inside this function: by the time execution reaches
 *   here the session lookup and task read have already happened, which on a cold
 *   token refresh is seconds. The server judges the deadline against this
 *   timestamp, so those seconds are exactly what a user racing the inclusive
 *   minute cannot afford to lose.
 */
export async function completeTask(
  taskId: string,
  actionAt: Date = new Date(),
): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const actorUserClientInstanceId = await resolveUserClientInstanceId(userId);

  const command = await completeAndQueueTaskCommand(
    taskId,
    actionAt.toISOString(),
    actorUserClientInstanceId,
  );
  const result = command.success
    ? parseCommandResult(command, null, userId)
    : { success: false, userId, errorCode: command.code, error: command.message };
  if (!result.success) return result;

  // Cancel native schedules before any later refetch/reconciliation work. If
  // the app is backgrounded immediately after completion, the OS must not keep
  // a stale final-call notification for this task.
  try {
    await cancelLocalReminderNotificationsForTaskAsync(taskId);
  } catch (cancelError) {
    console.warn('[task-actions] immediate reminder cancellation failed:', cancelError);
  }

  if (result.toStatus === 'ACCEPTED' && result.task?.has_proof) {
    const purgeResult = await purgeTaskProofForFinalState(taskId);
    if (!purgeResult.success) {
      console.warn('[task-actions] self-vouch proof cleanup failed:', purgeResult.error);
    }
  }

  return result;
}

export async function undoCompleteTask(taskId: string, _fromStatus: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const actorUserClientInstanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('undo_task_completion_v2' as any, {
    p_task_id: taskId,
    p_actor_user_client_instance_id: actorUserClientInstanceId,
  } as any);
  return parseCommandResult(data, error, userId);
}

export async function deleteTask(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const { data: task, error: taskFetchError } = await supabase
    .from('tasks')
    .select('id, recurrence_rule_id, status, created_at')
    .eq('id', taskId)
    .eq('user_id', userId)
    .single();

  if (taskFetchError || !task) {
    return { success: false, userId, error: taskFetchError?.message ?? 'Task not found.' };
  }

  if (!['ACTIVE', 'POSTPONED'].includes(task.status)) {
    return { success: false, userId, error: `Cannot delete task in ${task.status} status.` };
  }

  if (task.recurrence_rule_id) {
    return {
      success: false,
      userId,
      error: 'Recurring task instances cannot be deleted. Pause or stop the repetition instead.',
    };
  }

  if (!isTaskWithinDeleteWindow(task.created_at)) {
    return { success: false, userId, error: 'Delete window expired. Tasks can only be deleted within 1 hour.' };
  }

  const actorUserClientInstanceId = await resolveUserClientInstanceId(userId);
  return deleteWithGroupLinksDetached('task_id', taskId, userId, async () => {
    const { data, error } = await supabase.rpc('delete_task_v2' as any, {
      p_task_id: taskId,
      p_actor_user_client_instance_id: actorUserClientInstanceId,
    } as any);
    return parseCommandResult(data, error, userId);
  });
}

export async function surrenderTask(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const actorUserClientInstanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('surrender_task_v2' as any, {
    p_task_id: taskId,
    p_actor_user_client_instance_id: actorUserClientInstanceId,
  } as any);
  const result = parseCommandResult(data, error, userId);
  if (!result.success) return result;

  return result;
}

export async function decideVoucherTask(
  taskId: string,
  decision: 'ACCEPT' | 'DENY',
): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const instanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('decide_voucher_task_v2' as any, {
    p_task_id: taskId,
    p_decision: decision,
    p_actor_user_client_instance_id: instanceId,
  } as any);
  return parseCommandResult(data, error, userId);
}

export async function submitAiAppealTask(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const instanceId = await resolveUserClientInstanceId(userId);
  const command = await submitAndQueueAiAppealCommand(taskId, instanceId);
  return command.success
    ? parseCommandResult(command, null, userId)
    : { success: false, userId, errorCode: command.code, error: command.message };
}

export async function escalateAiTask(taskId: string, friendId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const instanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('escalate_ai_task_v2' as any, {
    p_task_id: taskId,
    p_friend_id: friendId,
    p_actor_user_client_instance_id: instanceId,
  } as any);
  return parseCommandResult(data, error, userId);
}

export async function acceptAiDenialTask(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const instanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('accept_ai_denial_v2' as any, {
    p_task_id: taskId,
    p_actor_user_client_instance_id: instanceId,
  } as any);
  return parseCommandResult(data, error, userId);
}

export async function overrideTask(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };
  const instanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('override_task_v2' as any, {
    p_task_id: taskId,
    p_actor_user_client_instance_id: instanceId,
  } as any);
  return parseCommandResult(data, error, userId);
}

export async function stopTaskRepetitions(taskId: string): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const { data: task, error: taskFetchError } = await supabase
    .from('tasks')
    .select('id, status, recurrence_rule_id')
    .eq('id', taskId)
    .eq('user_id', userId)
    .single();

  if (taskFetchError || !task) {
    return { success: false, userId, error: taskFetchError?.message ?? 'Task not found.' };
  }

  if (!task.recurrence_rule_id) {
    return { success: true, userId };
  }

  return stopRecurrenceRule(task.recurrence_rule_id, task);
}

// A group can link a series before it has generated an instance. Stop its
// definition directly, preserving every instance through the existing FK rule.
export async function stopRecurrenceRule(
  recurrenceRuleId: string,
  eventTask?: { id: string; status: string },
): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const actorUserClientInstanceId = eventTask
    ? await resolveUserClientInstanceId(userId)
    : null;
  const { data: rule, error: ruleFetchError } = await supabase
    .from('recurrence_rules')
    .select('id')
    .eq('id', recurrenceRuleId)
    .eq('user_id', userId)
    .maybeSingle();
  if (ruleFetchError) return { success: false, userId, error: ruleFetchError.message };
  if (!rule) return { success: true, userId };

  const deletion = await deleteWithGroupLinksDetached('recurrence_rule_id', recurrenceRuleId, userId, async () => {
    const { error } = await supabase
      .from('recurrence_rules')
      .delete()
      .eq('id', recurrenceRuleId)
      .eq('user_id', userId);
    return error
      ? { success: false, userId, error: error.message }
      : { success: true, userId };
  });
  if (!deletion.success) return deletion;

  if (eventTask) {
    const { error: stopEventError } = await supabase.from('task_events').insert({
      task_id: eventTask.id,
      event_type: 'REPETITION_STOPPED',
      actor_id: userId,
      actor_user_client_instance_id: actorUserClientInstanceId,
      from_status: eventTask.status,
      to_status: eventTask.status,
    });
    if (stopEventError) console.warn('[task-actions] REPETITION_STOPPED event insert failed:', stopEventError.message);
  }

  return { success: true, userId };
}

export async function setTaskRepetitionsPaused(taskId: string, paused: boolean): Promise<TaskMutationResult> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const actorUserClientInstanceId = await resolveUserClientInstanceId(userId);
  const { data, error } = await supabase.rpc('set_recurrence_paused' as any, {
    p_task_id: taskId,
    p_paused: paused,
    p_actor_user_client_instance_id: actorUserClientInstanceId,
  } as any);

  if (error) return { success: false, userId, error: error.message };

  const result = Array.isArray(data) ? data[0] : data;
  return {
    success: true,
    userId,
    recurrenceRuleId: (result as any)?.recurrence_rule_id,
    pausedAt: (result as any)?.paused_at ?? null,
    stateChanged: Boolean((result as any)?.state_changed),
  };
}

export async function updatePausedRecurrenceSettings(
  taskId: string,
  patch: PausedRecurrenceSettingsPatch,
): Promise<{ success: boolean; settings?: PausedRecurrenceSettings; error?: string }> {
  const userId = await getAuthenticatedUserId();
  if (!userId) return { success: false, error: 'Please sign in again and retry.' };

  const { data, error } = await (supabase.rpc as any)('update_paused_recurrence_settings', {
    p_task_id: taskId,
    p_time_of_day: patch.timeOfDay ?? null,
    p_failure_cost_cents: patch.failureCostCents ?? null,
    p_voucher_id: patch.voucherId ?? null,
    p_requires_proof: patch.requiresProof ?? null,
  });

  if (error) return { success: false, error: error.message };

  const row = (Array.isArray(data) ? data[0] : data) as {
    recurrence_rule_id?: string;
    time_of_day?: string;
    failure_cost_cents?: number;
    voucher_id?: string;
    requires_proof?: boolean;
    updated_at?: string;
  } | null;

  if (
    !row?.recurrence_rule_id
    || !row.time_of_day
    || !row.voucher_id
    || typeof row.failure_cost_cents !== 'number'
  ) {
    return { success: false, error: 'Future repetition settings could not be updated.' };
  }

  return {
    success: true,
    settings: {
      recurrenceRuleId: row.recurrence_rule_id,
      timeOfDay: row.time_of_day,
      failureCostCents: row.failure_cost_cents,
      voucherId: row.voucher_id,
      requiresProof: Boolean(row.requires_proof),
      updatedAt: row.updated_at ?? new Date().toISOString(),
    },
  };
}

export async function postponeTaskDeadline(taskId: string, nextDeadlineIso: string): Promise<TaskMutationResult> {
  const result = await postponeTask(taskId, nextDeadlineIso);
  if (!result.success) return { success: false, error: result.error };

  const userId = await getAuthenticatedUserId();
  return { success: true, userId: userId ?? undefined };
}

export async function uploadTaskProof(taskId: string, asset: ImagePickerAsset) {
  return uploadTaskProofAsset(taskId, asset);
}
