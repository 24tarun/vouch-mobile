import { supabase } from '@/lib/supabase';
import type { CommitmentTaskLink } from '@/lib/types';
import type { TaskMutationResult } from './task-actions';

// Link targets use ON DELETE SET NULL, but links must have exactly one target.
// Detach references in every accessible group before deleting that target.
// Keep the actual deleted rows so a rejected task command can restore them.
export async function deleteWithGroupLinksDetached(
  target: 'task_id' | 'recurrence_rule_id',
  targetId: string,
  userId: string,
  run: () => Promise<TaskMutationResult>,
): Promise<TaskMutationResult> {
  const removedLinks: CommitmentTaskLink[] = [];
  let failure: TaskMutationResult;
  try {
    const linkIds: string[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase
        .from('commitment_task_links')
        .select('id')
        .eq(target, targetId)
        .order('id')
        .range(offset, offset + 499);
      if (error) throw new Error(error.message);
      linkIds.push(...(data ?? []).map((link) => link.id));
      if ((data?.length ?? 0) < 500) break;
    }
    for (let offset = 0; offset < linkIds.length; offset += 100) {
      const { data, error } = await supabase
        .from('commitment_task_links')
        .delete()
        .eq(target, targetId)
        .in('id', linkIds.slice(offset, offset + 100))
        .select('*');
      if (error) throw new Error(error.message);
      removedLinks.push(...(data ?? []));
    }
    const result = await run();
    if (result.success) return result;
    failure = result;
  } catch (error) {
    failure = {
      success: false,
      userId,
      error: error instanceof Error ? error.message : 'Could not delete linked task or series.',
    };
  }

  try {
    for (let offset = 0; offset < removedLinks.length; offset += 100) {
      const { error } = await supabase
        .from('commitment_task_links')
        .upsert(removedLinks.slice(offset, offset + 100), {
          onConflict: 'id', ignoreDuplicates: true,
        });
      if (error) throw new Error(error.message);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Please refresh and relink the task.';
    return {
      ...failure,
      error: `${failure.error ?? 'Deletion failed.'} Some group links could not be restored: ${reason}`,
    };
  }
  return failure;
}
