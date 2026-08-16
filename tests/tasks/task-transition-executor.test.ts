import { QueryClient } from '@tanstack/react-query';

import {
  confirmAuthoritativeTaskTransition,
  executeTaskTransition,
  isTaskTransitionInFlight,
} from '@/lib/tasks/useTaskTransitionExecutor';

const command = {
  type: 'complete',
  taskId: 'task-executor-1',
  ownerId: 'owner-1',
  predictedStatus: 'ACCEPTED',
} as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

describe('task transition executor', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    confirmAuthoritativeTaskTransition(command.taskId);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['task-lists', 'owner-1', 'deadline_asc'], {
      dueSoonTasks: [{
        id: command.taskId, user_id: 'owner-1', voucher_id: 'owner-1', title: 'Expense tracking',
        deadline: '2026-08-10T20:00:00.000Z', status: 'ACTIVE', created_at: '2026-08-10T08:00:00.000Z',
      }],
      futureTasks: [], pastTasks: [], hasMorePast: false,
    });
  });

  afterEach(() => {
    confirmAuthoritativeTaskTransition(command.taskId);
    queryClient.clear();
  });

  it('prevents a duplicate command for the same task', async () => {
    const pending = deferred<any>();
    const first = executeTaskTransition(queryClient, command, () => pending.promise);
    expect(isTaskTransitionInFlight(command.taskId)).toBe(true);

    const duplicateRun = jest.fn();
    const duplicate = await executeTaskTransition(queryClient, command, duplicateRun);
    expect(duplicate).toMatchObject({ success: false, code: 'STALE_STATUS' });
    expect(duplicateRun).not.toHaveBeenCalled();

    pending.resolve({ success: true, task: null, fromStatus: 'ACTIVE', toStatus: 'ACCEPTED' });
    await first;
  });

  it('rolls back the latest rejected prediction', async () => {
    await executeTaskTransition(queryClient, command, async () => ({
      success: false, code: 'PROOF_REQUIRED', message: 'Proof required',
    }));
    const data = queryClient.getQueryData<any>(['task-lists', 'owner-1', 'deadline_asc']);
    expect(data.dueSoonTasks[0].status).toBe('ACTIVE');
  });

  it('does not apply a stale rollback after Realtime authority arrives', async () => {
    const pending = deferred<any>();
    const execution = executeTaskTransition(queryClient, command, () => pending.promise);
    confirmAuthoritativeTaskTransition(command.taskId);
    queryClient.setQueryData<any>(['task-lists', 'owner-1', 'deadline_asc'], (current: any) => ({
      ...current,
      dueSoonTasks: [],
      pastTasks: [{ ...current.pastTasks[0], id: command.taskId, status: 'AWAITING_VOUCHER' }],
    }));
    pending.resolve({ success: false, code: 'STALE_STATUS', message: 'Stale' });
    await execution;

    const data = queryClient.getQueryData<any>(['task-lists', 'owner-1', 'deadline_asc']);
    expect(data.pastTasks[0].status).toBe('AWAITING_VOUCHER');
  });
});
