import { memo, useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';
import {
  addLocalDays,
  eventTextColor,
  isSameLocalDay,
  startOfLocalDay,
  startOfWeekMonday,
  type CalendarItem,
} from '@/lib/calendar/calendar-model';

const MONTHS_EACH_SIDE = 60;
const TOTAL_MONTHS = MONTHS_EACH_SIDE * 2 + 1;
const WEEKDAY_HEADER_HEIGHT = 24;
const CHIP_HEIGHT = 15;
const DAY_NUMBER_HEIGHT = 22;

interface CalendarMonthViewProps {
  initialMonth: Date;
  items: CalendarItem[];
  onMonthChange: (monthStart: Date) => void;
  onPressDay: (day: Date) => void;
}

function monthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** Monday-aligned weeks covering the month: 4–6 rows. */
export function monthGridWeeks(month: Date): Date[][] {
  const first = startOfWeekMonday(month);
  const weeks: Date[][] = [];
  for (let week = 0; week < 6; week++) {
    const row = Array.from({ length: 7 }, (_, day) => addLocalDays(first, week * 7 + day));
    if (week > 0 && row[0].getMonth() !== month.getMonth()) break;
    weeks.push(row);
  }
  return weeks;
}

function itemsForDay(items: CalendarItem[], day: Date): CalendarItem[] {
  const start = startOfLocalDay(day).getTime();
  const end = addLocalDays(startOfLocalDay(day), 1).getTime();
  return items
    .filter((item) => item.startMs < end && item.endMs > start)
    .sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
}

export const CalendarMonthView = memo(function CalendarMonthView({
  initialMonth,
  items,
  onMonthChange,
  onPressDay,
}: CalendarMonthViewProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);

  const [baseMonth] = useState(() => {
    const anchor = monthStart(initialMonth);
    return new Date(anchor.getFullYear(), anchor.getMonth() - MONTHS_EACH_SIDE, 1);
  });
  const monthAt = useCallback(
    (index: number) => new Date(baseMonth.getFullYear(), baseMonth.getMonth() + index, 1),
    [baseMonth],
  );
  const months = useMemo(() => Array.from({ length: TOTAL_MONTHS }, (_, index) => index), []);

  const handleLayout = (event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height);

  const handleMomentumEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / width);
    onMonthChange(monthAt(index));
  };

  const today = new Date();

  const renderMonth = ({ item: index }: { item: number }) => {
    const month = monthAt(index);
    const weeks = monthGridWeeks(month);
    const rowHeight = (height - WEEKDAY_HEADER_HEIGHT) / weeks.length;
    const maxChips = Math.max(0, Math.floor((rowHeight - DAY_NUMBER_HEIGHT - 2) / (CHIP_HEIGHT + 2)));

    return (
      <View style={{ width, height }}>
        <View style={styles.weekdayRow}>
          {weeks[0].map((day) => (
            <Text key={day.toISOString()} style={styles.weekdayText}>
              {day.toLocaleDateString(undefined, { weekday: 'narrow' })}
            </Text>
          ))}
        </View>
        {weeks.map((week) => (
          <View key={week[0].toISOString()} style={[styles.weekRow, { height: rowHeight }]}>
            {week.map((day) => {
              const inMonth = day.getMonth() === month.getMonth();
              const isToday = isSameLocalDay(day, today);
              const dayItems = itemsForDay(items, day);
              const overflow = dayItems.length > maxChips;
              const shown = overflow ? dayItems.slice(0, Math.max(0, maxChips - 1)) : dayItems;
              return (
                <Pressable
                  key={day.toISOString()}
                  style={styles.dayCell}
                  onPress={() => onPressDay(day)}
                  accessibilityRole="button"
                  accessibilityLabel={`${day.toDateString()}, ${dayItems.length} items`}
                >
                  <Text
                    style={[
                      styles.dayNumber,
                      !inMonth && styles.dayNumberMuted,
                      isToday && styles.dayNumberToday,
                    ]}
                  >
                    {day.getDate()}
                  </Text>
                  {shown.map((item) => (
                    <View key={item.key} style={[styles.chip, { backgroundColor: item.color }, !inMonth && styles.chipMuted]}>
                      <Text style={[styles.chipText, { color: eventTextColor(item.color) }]} numberOfLines={1}>
                        {item.title || '(No title)'}
                      </Text>
                    </View>
                  ))}
                  {overflow ? (
                    <Text style={styles.moreText}>+{dayItems.length - shown.length}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    );
  };

  return (
    <View style={styles.root} onLayout={handleLayout}>
      {height > 0 ? (
        <FlatList
          data={months}
          keyExtractor={(index) => String(index)}
          renderItem={renderMonth}
          extraData={items}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={MONTHS_EACH_SIDE}
          getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
          onMomentumScrollEnd={handleMomentumEnd}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
        />
      ) : null}
    </View>
  );
});

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: {
    flex: 1,
  },
  weekdayRow: {
    height: WEEKDAY_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderStrong,
  },
  weekdayText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
    color: colors.textMuted,
  },
  weekRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderStrong,
  },
  dayCell: {
    flex: 1,
    paddingHorizontal: 2,
    paddingTop: 2,
    gap: 2,
    overflow: 'hidden',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
  },
  dayNumber: {
    height: DAY_NUMBER_HEIGHT - 2,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
  },
  dayNumberMuted: {
    color: colors.textSubtle,
  },
  dayNumberToday: {
    color: colors.accentCyan,
    fontWeight: '800',
  },
  chip: {
    height: CHIP_HEIGHT,
    borderRadius: 3,
    paddingHorizontal: 3,
    justifyContent: 'center',
  },
  chipMuted: {
    opacity: 0.5,
  },
  chipText: {
    fontSize: 9,
    fontWeight: '700',
  },
  moreText: {
    fontSize: 9,
    fontWeight: '700',
    color: colors.textMuted,
    paddingHorizontal: 3,
  },
});
