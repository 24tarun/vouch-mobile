import { deleteWithGroupLinksDetached } from '@/lib/tasks/task-group-link-deletion';

const mockFrom = jest.fn();
jest.mock('@/lib/supabase', () => ({ supabase: { from: (...args: unknown[]) => mockFrom(...args) } }));

function setup(restoreError: string | null = null) {
  const links = [{ id: 'link', commitment_id: 'morning', task_id: 'weight', recurrence_rule_id: null }];
  const events: string[] = [];
  mockFrom.mockImplementation(() => {
    let operation = 'read';
    const query: any = {
      select: jest.fn(() => query),
      eq: jest.fn(() => query),
      order: jest.fn(() => query),
      range: jest.fn(() => query),
      in: jest.fn(() => query),
      delete: jest.fn(() => { operation = 'delete'; return query; }),
      upsert: jest.fn(() => { operation = 'restore'; return query; }),
      then: (resolve: (value: unknown) => unknown) => {
        events.push(operation);
        return Promise.resolve(resolve({ data: links, error: operation === 'restore' && restoreError ? { message: restoreError } : null }));
      },
    };
    return query;
  });
  return events;
}

beforeEach(() => jest.clearAllMocks());

it.each(['task_id', 'recurrence_rule_id'] as const)('detaches %s links before deletion without restoring successful deletes', async (target) => {
  const events = setup();
  const result = await deleteWithGroupLinksDetached(target, 'weight', 'owner', async () => {
    events.push('command');
    return { success: true, userId: 'owner' };
  });
  expect(result.success).toBe(true);
  expect(events).toEqual(['read', 'delete', 'command']);
});

it('restores removed membership when the task command is rejected', async () => {
  const events = setup();
  const result = await deleteWithGroupLinksDetached('task_id', 'weight', 'owner', async () => ({ success: false, userId: 'owner', error: 'Protected task' }));
  expect(result.error).toBe('Protected task');
  expect(events).toEqual(['read', 'delete', 'restore']);
});

it('reports restoration failures instead of claiming rollback succeeded', async () => {
  setup('Connection failed');
  const result = await deleteWithGroupLinksDetached('task_id', 'weight', 'owner', async () => { throw new Error('Delete failed'); });
  expect(result.success).toBe(false);
  expect(result.error).toContain('Some group links could not be restored: Connection failed');
});
