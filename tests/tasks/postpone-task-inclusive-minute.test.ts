/* eslint-disable import/first */
const mockRpc = jest.fn();

jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn(async () => ({ data: { session: { user: { id: 'user-1' } } } })),
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

jest.mock('@/lib/user-client-instance', () => ({
  resolveUserClientInstanceId: jest.fn(async () => 'client-instance-1'),
}));

import { postponeTask } from '@/lib/task-postpone';

describe('postponeTask v2 command adapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRpc.mockResolvedValue({
      data: {
        success: true,
        task: { id: 'task-1', status: 'POSTPONED', deadline: '2027-05-05T13:00:00.000Z' },
        fromStatus: 'ACTIVE',
        toStatus: 'POSTPONED',
      },
      error: null,
    });
  });

  it('delegates deadline/state/reminder validation to the atomic RPC', async () => {
    const result = await postponeTask('task-1', '2027-05-05T13:00:00.000Z', 'client-instance-1');

    expect(result).toEqual({ success: true });
    expect(mockRpc).toHaveBeenCalledWith('postpone_task_v2', {
      p_task_id: 'task-1',
      p_new_deadline: '2027-05-05T13:00:00.000Z',
      p_actor_user_client_instance_id: 'client-instance-1',
    });
  });

  it('returns the authoritative inclusive-minute rejection', async () => {
    mockRpc.mockResolvedValueOnce({
      data: { success: false, code: 'DEADLINE_PASSED', message: 'The task deadline has passed.' },
      error: null,
    });

    const result = await postponeTask('task-1', '2027-05-05T13:00:00.000Z', 'client-instance-1');

    expect(result).toEqual({ success: false, error: 'The task deadline has passed.' });
  });

  it('rejects an invalid new deadline before sending a command', async () => {
    const result = await postponeTask('task-1', 'not-a-date', 'client-instance-1');
    expect(result).toEqual({ success: false, error: 'Deadline is invalid.' });
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
