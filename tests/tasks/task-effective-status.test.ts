import { getEffectiveTaskStatus, getNextMissedProjectionAt } from '@/lib/tasks/task-effective-status';

const task = {
  id: 'task-1',
  status: 'ACTIVE',
  deadline: '2026-08-10T07:00:00.000Z',
};

describe('task missed projection', () => {
  it('keeps the raw state through deadline + 59.999 seconds', () => {
    expect(getEffectiveTaskStatus(task, Date.parse('2026-08-10T07:00:59.999Z'))).toBe('ACTIVE');
  });

  it('projects MISSED exactly at deadline + 60 seconds', () => {
    expect(getEffectiveTaskStatus(task, Date.parse('2026-08-10T07:01:00.000Z'))).toBe('MISSED');
  });

  it('only schedules cutoffs for active raw states', () => {
    expect(getNextMissedProjectionAt([
      task,
      { ...task, id: 'task-2', status: 'POSTPONED', deadline: '2026-08-10T08:00:00.000Z' },
      { ...task, id: 'task-3', status: 'ACCEPTED', deadline: '2026-08-10T06:00:00.000Z' },
    ], Date.parse('2026-08-10T06:00:00.000Z'))).toBe(Date.parse('2026-08-10T07:01:00.000Z'));
  });
});
