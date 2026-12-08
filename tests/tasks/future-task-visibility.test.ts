import {
  clampHorizonDays,
  filterFutureTasks,
  readFutureTaskVisibility,
} from '@/lib/tasks/future-task-visibility';

const now = new Date(2026, 11, 1, 13, 0);
const due = (year: number, month: number, day: number, hour = 23, minute = 59) => ({
  deadline: new Date(year, month, day, hour, minute).toISOString(),
});

describe('future task visibility', () => {
  it('defaults to showing everything when the profile has no settings yet', () => {
    expect(readFutureTaskVisibility(null)).toEqual({ showFutureTasks: true, horizonDays: null });
  });

  it('hides all future tasks when the master switch is off', () => {
    expect(filterFutureTasks([due(2026, 11, 5)], { showFutureTasks: false, horizonDays: null }, now)).toEqual([]);
  });

  it('keeps tasks due through the end of the Nth day and hides later ones', () => {
    const lastIncluded = due(2026, 11, 11, 23, 59);
    const firstExcluded = due(2026, 11, 12, 0, 0);
    const result = filterFutureTasks([lastIncluded, firstExcluded], { showFutureTasks: true, horizonDays: 10 }, now);
    expect(result).toEqual([lastIncluded]);
  });

  it('clamps horizon days to the supported range', () => {
    expect(clampHorizonDays(0)).toBe(2);
    expect(clampHorizonDays(9999)).toBe(365);
    expect(clampHorizonDays(Number.NaN)).toBe(10);
  });
});
