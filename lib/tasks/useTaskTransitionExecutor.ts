import { useCallback } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import {
  applyTaskTransitionToCaches,
  mergeAuthoritativeTaskIntoCaches,
  restoreTaskTransitionCaches,
  snapshotTaskTransitionCaches,
  type TaskCommandResult,
  type TaskTransitionCommand,
} from '@/lib/tasks/task-transition-cache';

const activeTransitionTokens = new Map<string, symbol>();

export function isTaskTransitionInFlight(taskId: string): boolean {
  return activeTransitionTokens.has(taskId);
}

export function confirmAuthoritativeTaskTransition(taskId: string): void {
  activeTransitionTokens.delete(taskId);
}

export async function executeTaskTransition(
  queryClient: QueryClient,
  command: TaskTransitionCommand,
  run: () => Promise<TaskCommandResult>,
): Promise<TaskCommandResult> {
  if (activeTransitionTokens.has(command.taskId)) {
    return { success: false, code: 'STALE_STATUS', message: 'This task is already being updated.' };
  }

  const token = Symbol(command.type);
  activeTransitionTokens.set(command.taskId, token);
  const cancellationKeys = [
    ['task-lists', command.ownerId],
    ['task-detail', command.taskId],
    ...(command.type === 'voucher-decision'
      ? [['friend-queue', command.voucherId]]
      : []),
    ...(command.type === 'rectification-decision' || command.type === 'direct-rectification'
      ? [['rectification-queue', command.voucherId]]
      : []),
  ];
  for (const queryKey of cancellationKeys) void queryClient.cancelQueries({ queryKey });
  const snapshot = snapshotTaskTransitionCaches(queryClient, command);
  applyTaskTransitionToCaches(queryClient, command);

  try {
    const result = await run();
    if (activeTransitionTokens.get(command.taskId) !== token) return result;
    if (!result.success) {
      restoreTaskTransitionCaches(queryClient, snapshot);
      return result;
    }
    if (result.task) mergeAuthoritativeTaskIntoCaches(queryClient, command.ownerId, result.task);
    return result;
  } catch (error) {
    if (activeTransitionTokens.get(command.taskId) === token) {
      restoreTaskTransitionCaches(queryClient, snapshot);
    }
    return {
      success: false,
      code: 'QUEUE_FAILED',
      message: error instanceof Error ? error.message : 'Could not update task.',
    };
  } finally {
    if (activeTransitionTokens.get(command.taskId) === token) {
      activeTransitionTokens.delete(command.taskId);
    }
    void queryClient.invalidateQueries({ queryKey: ['task-lists', command.ownerId] });
    void queryClient.invalidateQueries({ queryKey: ['task-detail', command.taskId] });
    void queryClient.invalidateQueries({ queryKey: ['ledger', command.ownerId] });
    void queryClient.invalidateQueries({ queryKey: ['ai-voucher-quota', command.ownerId] });
    if (command.type === 'voucher-decision') {
      void queryClient.invalidateQueries({ queryKey: ['friend-queue', command.voucherId] });
    }
    if (command.type === 'escalate-ai') {
      void queryClient.invalidateQueries({ queryKey: ['friend-queue', command.friendId] });
    }
    if (command.type === 'rectification-decision' || command.type === 'direct-rectification') {
      void queryClient.invalidateQueries({ queryKey: ['rectification-queue', command.voucherId] });
    }
  }
}

export function useTaskTransitionExecutor() {
  const queryClient = useQueryClient();

  const execute = useCallback(async (
    command: TaskTransitionCommand,
    run: () => Promise<TaskCommandResult>,
  ): Promise<TaskCommandResult> => {
    return executeTaskTransition(queryClient, command, run);
  }, [queryClient]);

  return { execute };
}
