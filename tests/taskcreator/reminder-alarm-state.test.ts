import {
  buildReminderCreationArrays,
  carryReminderAlarmSelectionsBySource,
} from '@/components/tasks/reminder-alarm-state';
import type { DraftReminder } from '@/components/tasks/types';

function reminder(
  source: DraftReminder['source'],
  reminderAt: string,
  alarmEnabled = false,
): DraftReminder {
  return {
    id: `${source}-${reminderAt}`,
    source,
    reminderAt: new Date(reminderAt),
    alarmEnabled,
  };
}

describe('creator reminder alarm state', () => {
  it('keeps rebuilt reminders off unless their source was explicitly enabled', () => {
    const rebuilt = [
      reminder('DEFAULT_DEADLINE_1H', '2026-08-09T21:00:00.000Z'),
      reminder('DEFAULT_DEADLINE_10M', '2026-08-09T21:50:00.000Z'),
    ];

    expect(carryReminderAlarmSelectionsBySource([], rebuilt).map((item) => item.alarmEnabled))
      .toEqual([false, false]);

    const existing = [{ ...rebuilt[1], alarmEnabled: true }];
    expect(carryReminderAlarmSelectionsBySource(existing, rebuilt).map((item) => item.alarmEnabled))
      .toEqual([false, true]);
  });

  it('builds aligned timestamp, source, and alarm arrays', () => {
    const reminders = [
      reminder('MANUAL', '2026-08-09T20:30:00.000Z', true),
      reminder('DEFAULT_DEADLINE_10M', '2026-08-09T21:50:00.000Z'),
    ];

    expect(buildReminderCreationArrays(reminders)).toEqual({
      reminderAt: ['2026-08-09T20:30:00.000Z', '2026-08-09T21:50:00.000Z'],
      reminderSources: ['MANUAL', 'DEFAULT_DEADLINE_10M'],
      reminderAlarmEnabled: [true, false],
    });
  });
});
