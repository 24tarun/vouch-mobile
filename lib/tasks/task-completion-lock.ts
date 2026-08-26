// The client mirrors the server's completion-editing gate so the UI predicts
// exactly what supabase/functions/task-proof-upload will accept. The status
// list itself is imported (not copied) from the server module so the two
// sides cannot drift again -- see code-review/02-correctness-findings.md #1.
import { COMPLETION_EDITABLE_STATUSES } from '../../supabase/functions/task-proof-upload/task-proof-deadline';

export const DEADLINE_INCLUSIVE_MINUTE_MS = 60 * 1000;

export { COMPLETION_EDITABLE_STATUSES };

const completionEditableStatusSet = new Set<string>(COMPLETION_EDITABLE_STATUSES);

export function getTaskDeadlineCutoffIso(now: Date = new Date()): string {
  return new Date(now.getTime() - DEADLINE_INCLUSIVE_MINUTE_MS).toISOString();
}

export function isTaskCompletionLocked(
  status: string | null | undefined,
  deadlineIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!status || !completionEditableStatusSet.has(status)) return false;

  const deadlineMs = deadlineIso ? new Date(deadlineIso).getTime() : NaN;
  if (!Number.isFinite(deadlineMs)) return true;

  return nowMs >= deadlineMs + DEADLINE_INCLUSIVE_MINUTE_MS;
}
