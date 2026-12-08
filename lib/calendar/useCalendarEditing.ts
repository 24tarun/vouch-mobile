import { useCallback, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import Toast from 'react-native-toast-message';
import { useAuth } from '@/hooks/useAuth';
import { calendarQueryKey } from '@/lib/calendar/useCalendarRange';
import { eventFillColor, type CalendarItem } from '@/lib/calendar/calendar-model';
import {
  deleteBlock,
  setBlockColor,
  setEventColor,
  updateBlockRange,
  updateEventRange,
  type CalendarMutationResult,
} from '@/lib/calendar/calendar-mutations';
import { deleteTask, postponeTaskDeadline } from '@/lib/tasks/task-actions';
import type { PlannableTask } from '@/components/calendar/CalendarSlotPicker';

interface ItemOverride {
  startMs?: number;
  endMs?: number;
  colorName?: string | null;
  hidden?: boolean;
}

function formatWhen(ms: number): string {
  const date = new Date(ms);
  return `${date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

function showError(message: string) {
  Toast.show({ type: 'error', text1: message });
}

/**
 * Calendar editing on top of the fetched items: optimistic moves, resizes and
 * colour changes, deletes, postponing via deadline pins, and scheduling a task
 * into an empty slot. Each change shows immediately and rolls back on failure.
 */
export function useCalendarEditing(items: CalendarItem[]) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [overrides, setOverrides] = useState<Record<string, ItemOverride>>({});
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<{ startMs: number; endMs: number } | null>(null);

  const displayItems = useMemo(() => items.flatMap((item) => {
    const override = overrides[item.key];
    if (!override) return [item];
    if (override.hidden) return [];
    const colorName = override.colorName !== undefined ? override.colorName : item.colorName;
    return [{
      ...item,
      startMs: override.startMs ?? item.startMs,
      endMs: override.endMs ?? item.endMs,
      colorName,
      color: eventFillColor(colorName, item.status),
    }];
  }), [items, overrides]);

  const setOverride = (key: string, override: ItemOverride | null) => {
    setOverrides((current) => {
      const next = { ...current };
      if (override) next[key] = { ...current[key], ...override };
      else delete next[key];
      return next;
    });
  };

  const refresh = useCallback(async (alsoTaskLists = false) => {
    await queryClient.invalidateQueries({ queryKey: calendarQueryKey(userId) });
    if (alsoTaskLists) await queryClient.invalidateQueries({ queryKey: ['task-lists'] });
  }, [queryClient, userId]);

  /** Apply an override, run the save, then drop the override once fresh data is in. */
  const runOptimistic = async (key: string, override: ItemOverride, save: () => Promise<CalendarMutationResult>) => {
    setOverride(key, override);
    setBusyKey(key);
    try {
      const result = await save();
      if (result.error) showError(result.error);
      await refresh();
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not save. Please try again.');
    } finally {
      setOverride(key, null);
      setBusyKey((current) => (current === key ? null : current));
    }
  };

  const handleMoveCommit = useCallback((item: CalendarItem, startMs: number, endMs: number) => {
    void runOptimistic(item.key, { startMs, endMs }, () => (
      item.blockId
        ? updateBlockRange(item.blockId, startMs, endMs)
        : updateEventRange(item.taskId!, startMs, endMs)
    ));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const handlePinDrop = useCallback((item: CalendarItem, newDeadlineMs: number) => {
    if (!item.taskId) return;
    const taskId = item.taskId;
    Alert.alert(
      'Postpone deadline?',
      `${item.title}\n\n${formatWhen(item.deadlineMs)} → ${formatWhen(newDeadlineMs)}\n\nYou can only postpone a task once. After this, its deadline is locked.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Postpone',
          onPress: () => {
            void runOptimistic(item.key, { startMs: newDeadlineMs, endMs: newDeadlineMs + 60_000 }, async () => {
              const result = await postponeTaskDeadline(taskId, new Date(newDeadlineMs).toISOString());
              if (!result.success) return { error: result.error ?? 'Could not postpone.' };
              Toast.show({ type: 'success', text1: `Postponed to ${formatWhen(newDeadlineMs)}` });
              await refresh(true);
              return {};
            });
          },
        },
      ],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const selectedItem = useMemo(
    () => (selectedKey ? displayItems.find((item) => item.key === selectedKey) ?? null : null),
    [displayItems, selectedKey],
  );

  const handleColor = (color: string | null) => {
    const item = selectedItem;
    if (!item) return;
    void runOptimistic(item.key, { colorName: color }, () => (
      item.blockId ? setBlockColor(item.blockId, color) : setEventColor(item.taskId!, color)
    ));
  };

  const handleDelete = () => {
    const item = selectedItem;
    if (!item) return;
    const isBlock = Boolean(item.blockId);
    Alert.alert(
      isBlock ? 'Delete this time block?' : 'Delete this task?',
      isBlock ? 'The task itself stays.' : 'Tasks can only be deleted within an hour of creating them.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            setSelectedKey(null);
            void runOptimistic(item.key, { hidden: true }, async () => {
              if (item.blockId) return deleteBlock(item.blockId);
              const result = await deleteTask(item.taskId!);
              if (!result.success) return { error: result.error ?? 'Could not delete task.' };
              await refresh(true);
              return {};
            });
          },
        },
      ],
    );
  };

  const handleOpenTask = () => {
    const taskId = selectedItem?.taskId;
    setSelectedKey(null);
    if (taskId) router.push(`/(app)/tasks/${taskId}` as any);
  };

  /** Attach an existing task: move its event range into the slot (vouch-web behaviour). */
  const handlePickTask = async (task: PlannableTask, range: { startMs: number; endMs: number }) => {
    setPendingSelection(null);
    const key = `task:${task.id}`;
    await runOptimistic(key, { startMs: range.startMs, endMs: range.endMs }, async () => {
      const result = await updateEventRange(task.id, range.startMs, range.endMs);
      if (!result.error) Toast.show({ type: 'success', text1: `Scheduled ${task.title}` });
      return result;
    });
  };

  const handleTaskCreated = (title: string) => {
    setPendingSelection(null);
    Toast.show({ type: 'success', text1: `Created ${title}` });
    void refresh(true);
  };

  return {
    displayItems,
    selectedItem,
    busy: busyKey !== null && busyKey === selectedKey,
    pendingSelection,
    openItem: (item: CalendarItem) => setSelectedKey(item.key),
    closeItem: () => setSelectedKey(null),
    handleMoveCommit,
    handlePinDrop,
    handleCreateSelection: (startMs: number, endMs: number) => setPendingSelection({ startMs, endMs }),
    closeSlotPicker: () => setPendingSelection(null),
    handleInvalidDrop: showError,
    handleColor,
    handleDelete,
    handleOpenTask,
    handlePickTask,
    handleTaskCreated,
    updateSelection: (range: { startMs: number; endMs: number }) => setPendingSelection(range),
  };
}
