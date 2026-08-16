import type { DraftReminder } from './types';

export function carryReminderAlarmSelectionsBySource(
  existingReminders: DraftReminder[],
  rebuiltReminders: DraftReminder[],
): DraftReminder[] {
  const alarmEnabledBySource = new Map(
    existingReminders.map((reminder) => [reminder.source, reminder.alarmEnabled]),
  );

  return rebuiltReminders.map((reminder) => ({
    ...reminder,
    alarmEnabled: alarmEnabledBySource.get(reminder.source) ?? false,
  }));
}

export function buildReminderCreationArrays(reminders: DraftReminder[]) {
  return {
    reminderAt: reminders.map((reminder) => reminder.reminderAt.toISOString()),
    reminderSources: reminders.map((reminder) => reminder.source),
    reminderAlarmEnabled: reminders.map((reminder) => reminder.alarmEnabled),
  };
}
