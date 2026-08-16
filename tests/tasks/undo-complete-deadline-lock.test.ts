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
jest.mock('@/lib/task-postpone', () => ({ postponeTask: jest.fn() }));
jest.mock('@/lib/notifications', () => ({ cancelLocalReminderNotificationsForTaskAsync: jest.fn() }));
jest.mock('@/lib/task-proof-upload', () => ({
  purgeTaskProofForFinalState: jest.fn(), queueAiEvalForTask: jest.fn(),
  removeCurrentTaskProofAsset: jest.fn(), uploadTaskProofAsset: jest.fn(),
}));
jest.mock('@/lib/google-calendar-mobile-sync', () => ({
  syncGoogleCalendarTaskAfterDelete: jest.fn(), syncGoogleCalendarTaskAfterSurrender: jest.fn(),
}));

import { undoCompleteTask } from '@/lib/tasks/task-actions';

describe('undoCompleteTask authoritative deadline lock', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRpc.mockResolvedValue({
      data: {
        success: true,
        task: { id: 'task-1', status: 'ACTIVE' },
        fromStatus: 'AWAITING_VOUCHER',
        toStatus: 'ACTIVE',
      },
      error: null,
    });
  });

  it('uses the atomic v2 command and returns its restored state', async () => {
    const result = await undoCompleteTask('task-1', 'AWAITING_VOUCHER');
    expect(result).toMatchObject({ success: true, fromStatus: 'AWAITING_VOUCHER', toStatus: 'ACTIVE' });
    expect(mockRpc).toHaveBeenCalledWith('undo_task_completion_v2', {
      p_task_id: 'task-1',
      p_actor_user_client_instance_id: 'client-instance-1',
    });
  });

  it('returns the server deadline race without a client-side write', async () => {
    mockRpc.mockResolvedValueOnce({
      data: { success: false, code: 'DEADLINE_PASSED', message: 'The task deadline has passed.' },
      error: null,
    });
    const result = await undoCompleteTask('task-1', 'AWAITING_VOUCHER');
    expect(result).toMatchObject({ success: false, errorCode: 'DEADLINE_PASSED', error: 'The task deadline has passed.' });
  });
});
