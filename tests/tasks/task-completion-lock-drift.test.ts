import { COMPLETION_EDITABLE_STATUSES as CLIENT_STATUSES } from '@/lib/tasks/task-completion-lock';
import { COMPLETION_EDITABLE_STATUSES as SERVER_STATUSES } from '../../supabase/functions/task-proof-upload/task-proof-deadline';

// Guards against code-review/02-correctness-findings.md #1: the client used to
// predict a different set of "completion still editable" statuses than the
// edge function actually enforces, so the client would let a user shoot and
// upload proof that the server then rejected after the fact. The client now
// imports this list from the server module, so this test really just proves
// the import wiring hasn't been forked back apart with a local copy.
describe('client/server completion-lock status parity', () => {
  it('the client status list is reference-identical to the server status list', () => {
    expect(CLIENT_STATUSES).toBe(SERVER_STATUSES);
  });

  it('the two sets contain exactly the same statuses', () => {
    expect([...CLIENT_STATUSES].sort()).toEqual([...SERVER_STATUSES].sort());
  });
});
