import { previewMove, previewPin, previewResize, selectionRange } from '@/lib/calendar/calendar-drag';
import type { CalendarItem } from '@/lib/calendar/calendar-model';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

function item(overrides: Partial<CalendarItem> = {}): CalendarItem {
  return {
    key: 'task:1',
    taskId: '1',
    title: 'Deep work',
    status: 'ACTIVE',
    startMs: at(2, 10),
    endMs: at(2, 11),
    color: '#60A5FA',
    isPin: false,
    isBlock: false,
    colorName: null,
    blockId: null,
    deadlineMs: at(4, 23, 59),
    moveLimitMs: at(4, 23, 59),
    moveLockReason: null,
    pinLockReason: null,
    ...overrides,
  };
}

describe('calendar drag previews', () => {
  it('moves by whole days and quarter-hour slots', () => {
    const preview = previewMove(item(), 1, 2);
    expect(preview).toEqual({ startMs: at(3, 10, 30), endMs: at(3, 11, 30), error: null });
  });

  it('rejects moves that end after the deadline', () => {
    const preview = previewMove(item({ moveLimitMs: at(2, 11) }), 0, 1);
    expect(preview.error).toMatch(/deadline/i);
  });

  it('rejects moves that cross midnight', () => {
    const preview = previewMove(item({ startMs: at(2, 23), endMs: at(2, 23, 45) }), 0, 2);
    expect(preview.error).toMatch(/midnight/);
  });

  it('clamps resize to at least 15 minutes and at most midnight or the deadline', () => {
    expect(previewResize(item(), -10).endMs).toBe(at(2, 10, 15));
    expect(previewResize(item({ moveLimitMs: at(2, 11, 30) }), 8).endMs).toBe(at(2, 11, 30));
    expect(previewResize(item(), 100).endMs).toBe(at(3, 0));
  });

  it('moves a deadline pin and refuses past times', () => {
    const pin = item({ isPin: true, startMs: at(2, 23, 59), endMs: at(3, 0), deadlineMs: at(2, 23, 59) });
    expect(previewPin(pin, 1, 0, at(1, 12)).startMs).toBe(at(3, 23, 59));
    expect(previewPin(pin, -2, 0, at(1, 12)).error).toMatch(/future/);
  });

  it('turns a press-and-hold into a one-hour selection and a drag into a snapped range', () => {
    const day = new Date(2026, 11, 2);
    expect(selectionRange(day, 9 * 60 + 7, 9 * 60 + 7, false)).toEqual({ startMs: at(2, 9), endMs: at(2, 10) });
    expect(selectionRange(day, 14 * 60 + 20, 12 * 60 + 5, true)).toEqual({ startMs: at(2, 12), endMs: at(2, 14, 30) });
  });
});
