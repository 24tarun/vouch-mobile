import {
  getTaskDeadlineCutoffIso,
  isTaskCompletionLocked,
} from '@/lib/tasks/task-completion-lock';

describe('completed task deadline lock', () => {
  const deadlineIso = '2026-07-19T12:00:00.000Z';

  // ACCEPTED was previously (incorrectly) treated as still-editable client-side
  // while the server never locked it -- see code-review/02-correctness-findings.md
  // #1. ACTIVE/POSTPONED are locked server-side and must be locked here too.
  it.each(['ACTIVE', 'POSTPONED', 'AWAITING_VOUCHER', 'AWAITING_AI', 'MARKED_COMPLETE'])(
    'locks %s at the end of the inclusive deadline minute',
    (status) => {
      expect(isTaskCompletionLocked(status, deadlineIso, Date.parse('2026-07-19T12:00:59.999Z'))).toBe(false);
      expect(isTaskCompletionLocked(status, deadlineIso, Date.parse('2026-07-19T12:01:00.000Z'))).toBe(true);
    },
  );

  it('never locks ACCEPTED, matching the server which does not gate it', () => {
    expect(isTaskCompletionLocked('ACCEPTED', deadlineIso, Date.parse('2026-07-19T12:01:00.000Z'))).toBe(false);
  });

  it('does not lock AI denial resubmission state', () => {
    expect(isTaskCompletionLocked('AWAITING_USER', deadlineIso, Date.parse('2026-07-19T12:01:00.000Z'))).toBe(false);
  });

  it('builds the database cutoff used by conditional mutations', () => {
    expect(getTaskDeadlineCutoffIso(new Date('2026-07-19T12:00:59.999Z'))).toBe('2026-07-19T11:59:59.999Z');
  });
});
