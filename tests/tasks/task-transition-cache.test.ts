import { QueryClient } from '@tanstack/react-query';

import {
  applyTaskTransitionToCaches,
  mergeAuthoritativeTaskIntoCaches,
  restoreTaskTransitionCaches,
  snapshotTaskTransitionCaches,
} from '@/lib/tasks/task-transition-cache';

function buckets(status = 'ACTIVE') {
  return {
    dueSoonTasks: [{
      id: 'task-1', user_id: 'owner-1', voucher_id: 'owner-1', title: 'Expense tracking',
      deadline: '2026-08-10T20:00:00.000Z', status, created_at: '2026-08-10T08:00:00.000Z',
    }],
    futureTasks: [],
    pastTasks: [],
    hasMorePast: true,
  };
}

describe('optimistic task transition caches', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
    queryClient.setQueryData(['task-lists', 'owner-1', 'deadline_asc'], buckets());
    queryClient.setQueryData(['task-lists', 'owner-1', 'created_desc'], buckets());
    queryClient.setQueryData(['task-detail', 'task-1'], {
      task: { ...buckets().dueSoonTasks[0], has_proof: true },
      proof: { id: 'proof-1' },
      reminders: [{ id: 'reminder-1' }],
    });
  });

  it('reclassifies every sort cache and clears local final-state fields', () => {
    applyTaskTransitionToCaches(queryClient, {
      type: 'complete', taskId: 'task-1', ownerId: 'owner-1', predictedStatus: 'ACCEPTED',
    });

    for (const sort of ['deadline_asc', 'created_desc']) {
      const data = queryClient.getQueryData<any>(['task-lists', 'owner-1', sort]);
      expect(data.dueSoonTasks).toHaveLength(0);
      expect(data.pastTasks[0].status).toBe('ACCEPTED');
    }
    const detail = queryClient.getQueryData<any>(['task-detail', 'task-1']);
    expect(detail.task.status).toBe('ACCEPTED');
    expect(detail.proof).toBeNull();
    expect(detail.reminders).toEqual([]);
  });

  it('restores the full snapshot after rejection', () => {
    const command = {
      type: 'surrender', taskId: 'task-1', ownerId: 'owner-1',
    } as const;
    const snapshot = snapshotTaskTransitionCaches(queryClient, command);
    applyTaskTransitionToCaches(queryClient, command);
    restoreTaskTransitionCaches(queryClient, snapshot);
    expect(queryClient.getQueryData<any>(['task-lists', 'owner-1', 'deadline_asc']).dueSoonTasks[0].status).toBe('ACTIVE');
  });

  it('lets an authoritative conflicting snapshot replace the prediction', () => {
    applyTaskTransitionToCaches(queryClient, {
      type: 'complete', taskId: 'task-1', ownerId: 'owner-1', predictedStatus: 'ACCEPTED',
    });
    mergeAuthoritativeTaskIntoCaches(queryClient, 'owner-1', {
      ...buckets().dueSoonTasks[0],
      status: 'AWAITING_VOUCHER',
    } as any);
    expect(queryClient.getQueryData<any>(['task-detail', 'task-1']).task.status).toBe('AWAITING_VOUCHER');
  });

  it('removes voucher decisions from the voucher queue', () => {
    queryClient.setQueryData(['friend-queue', 'voucher-1'], [{ id: 'task-1' }, { id: 'task-2' }]);
    applyTaskTransitionToCaches(queryClient, {
      type: 'voucher-decision', taskId: 'task-1', ownerId: 'owner-1', voucherId: 'voucher-1', decision: 'DENY',
    });
    expect(queryClient.getQueryData<any[]>(['friend-queue', 'voucher-1'])).toEqual([{ id: 'task-2' }]);
  });
});
