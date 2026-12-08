import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useNavigation, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';
import { CalendarTimeline, type CalendarTimelineHandle } from '@/components/calendar/CalendarTimeline';
import { CalendarMonthView, monthGridWeeks } from '@/components/calendar/CalendarMonthView';
import {
  CALENDAR_VIEW_OPTIONS,
  CalendarViewMenu,
  type CalendarViewMode,
} from '@/components/calendar/CalendarViewMenu';
import { useCalendarWindow } from '@/lib/calendar/useCalendarRange';
import { useCalendarEditing } from '@/lib/calendar/useCalendarEditing';
import { CalendarEventSheet } from '@/components/calendar/CalendarEventSheet';
import { CalendarSlotPicker } from '@/components/calendar/CalendarSlotPicker';
import {
  addLocalDays,
  isSameLocalDay,
  startOfLocalDay,
  startOfWeekMonday,
} from '@/lib/calendar/calendar-model';

const VIEW_STORAGE_KEY = 'vouch_calendar_view';
const HEADER_HEIGHT = 48;
const VISIBLE_DAYS: Record<Exclude<CalendarViewMode, 'month'>, number> = { day: 1, '3day': 3, week: 7 };

function firstOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** Where a timeline view should open: weeks start on Monday, others on the day itself. */
function timelineStart(mode: CalendarViewMode, day: Date): Date {
  return mode === 'week' ? startOfWeekMonday(day) : startOfLocalDay(day);
}

export default function CalendarScreen() {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const router = useRouter();
  const navigation = useNavigation();

  const timelineRef = useRef<CalendarTimelineHandle>(null);
  const hourHeightRef = useRef<number | undefined>(undefined);
  const [mode, setMode] = useState<CalendarViewMode>('3day');
  const [menuOpen, setMenuOpen] = useState(false);
  // Bumped to remount the active view at `anchorDay` (view switches, month "today").
  const [viewKey, setViewKey] = useState(0);
  const [anchorDay, setAnchorDay] = useState(() => startOfLocalDay(new Date()));
  const [firstVisibleDay, setFirstVisibleDay] = useState(() => startOfLocalDay(new Date()));
  const [visibleMonth, setVisibleMonth] = useState(() => firstOfMonth(new Date()));

  const switchMode = useCallback((next: CalendarViewMode, focusDay: Date) => {
    setMode(next);
    if (next === 'month') {
      setVisibleMonth(firstOfMonth(focusDay));
    } else {
      const start = timelineStart(next, focusDay);
      setAnchorDay(start);
      setFirstVisibleDay(start);
    }
    setViewKey((key) => key + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(VIEW_STORAGE_KEY)
      .then((stored) => {
        if (cancelled || !CALENDAR_VIEW_OPTIONS.some((option) => option.mode === stored)) return;
        switchMode(stored as CalendarViewMode, new Date());
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [switchMode]);

  const isMonth = mode === 'month';
  const monthGridStart = useMemo(() => monthGridWeeks(visibleMonth)[0][0], [visibleMonth]);
  const { items, error } = useCalendarWindow(
    isMonth ? monthGridStart : firstVisibleDay,
    isMonth ? 42 : VISIBLE_DAYS[mode as Exclude<CalendarViewMode, 'month'>],
  );

  const editing = useCalendarEditing(items);

  const labelDate = isMonth ? visibleMonth : firstVisibleDay;
  const monthLabel = labelDate.toLocaleDateString(undefined, {
    month: 'long',
    ...(labelDate.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });

  const handleSelectMode = (next: CalendarViewMode) => {
    setMenuOpen(false);
    if (next === mode) return;
    // Keep today in view when it's on screen; otherwise keep the date being viewed.
    const today = startOfLocalDay(new Date());
    const todayOnScreen = isMonth
      ? visibleMonth.getMonth() === today.getMonth() && visibleMonth.getFullYear() === today.getFullYear()
      : today >= firstVisibleDay && today < addLocalDays(firstVisibleDay, VISIBLE_DAYS[mode as Exclude<CalendarViewMode, 'month'>]);
    const focus = todayOnScreen ? today : isMonth ? visibleMonth : firstVisibleDay;
    switchMode(next, focus);
    AsyncStorage.setItem(VIEW_STORAGE_KEY, next).catch(() => {});
  };

  // Tapping the Calendar tab while already on it returns to today.
  useEffect(() => navigation.addListener('tabPress' as never, () => {
    if (!navigation.isFocused()) return;
    if (mode === 'month') {
      if (!isSameLocalDay(visibleMonth, firstOfMonth(new Date()))) switchMode('month', new Date());
    } else {
      timelineRef.current?.scrollToDay(new Date());
    }
  }), [mode, navigation, switchMode, visibleMonth]);

  const handlePressMonthDay = useCallback((day: Date) => {
    switchMode('day', day);
    AsyncStorage.setItem(VIEW_STORAGE_KEY, 'day').catch(() => {});
  }, [switchMode]);

  const handleHourHeightChange = useCallback((value: number) => {
    hourHeightRef.current = value;
  }, []);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.monthText} numberOfLines={1}>{monthLabel}</Text>
        <Pressable
          style={[styles.todayButton, menuOpen && styles.todayButtonActive]}
          onPress={() => setMenuOpen(true)}
          accessibilityRole="button"
          accessibilityState={{ expanded: menuOpen }}
          accessibilityLabel="Calendar view"
        >
          <View style={styles.todayIcon}>
            <Text style={styles.todayIconText}>{new Date().getDate()}</Text>
          </View>
        </Pressable>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {isMonth ? (
        <CalendarMonthView
          key={`month-${viewKey}`}
          initialMonth={visibleMonth}
          items={editing.displayItems}
          onMonthChange={setVisibleMonth}
          onPressDay={handlePressMonthDay}
        />
      ) : (
        <CalendarTimeline
          key={`${mode}-${viewKey}`}
          ref={timelineRef}
          visibleDays={VISIBLE_DAYS[mode as Exclude<CalendarViewMode, 'month'>]}
          snapToPages={mode === 'week'}
          initialDay={anchorDay}
          initialHourHeight={hourHeightRef.current}
          onHourHeightChange={handleHourHeightChange}
          items={editing.displayItems}
          onPressItem={editing.openItem}
          onFirstVisibleDayChange={setFirstVisibleDay}
          onMoveCommit={editing.handleMoveCommit}
          onPinDrop={editing.handlePinDrop}
          onCreateSelection={editing.handleCreateSelection}
          onInvalidDrop={editing.handleInvalidDrop}
          pendingSelection={editing.pendingSelection}
        />
      )}

      <Pressable
        style={styles.fab}
        onPress={() => router.push({ pathname: '/tasks', params: { create: '1' } } as any)}
        accessibilityRole="button"
        accessibilityLabel="Create task"
      >
        <Feather name="plus" size={26} color="#FFFFFF" />
      </Pressable>

      <CalendarEventSheet
        item={editing.selectedItem}
        busy={editing.busy}
        onClose={editing.closeItem}
        onColor={editing.handleColor}
        onOpenTask={editing.handleOpenTask}
        onDelete={editing.handleDelete}
      />

      <CalendarSlotPicker
        selection={editing.pendingSelection}
        onRangeChange={editing.updateSelection}
        onPickExisting={(task, range) => { void editing.handlePickTask(task, range); }}
        onCreated={editing.handleTaskCreated}
        onClose={editing.closeSlotPicker}
      />

      <CalendarViewMenu
        visible={menuOpen}
        mode={mode}
        topOffset={HEADER_HEIGHT}
        onSelect={handleSelectMode}
        onClose={() => setMenuOpen(false)}
      />
    </SafeAreaView>
  );
}

const makeStyles = (colors: Colors, isDark: boolean) => StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 20,
    paddingRight: 14,
    paddingTop: 2,
    paddingBottom: 6,
  },
  monthText: {
    flex: 1,
    fontSize: 22,
    fontWeight: '600',
    color: colors.text,
    letterSpacing: -0.3,
  },
  todayButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayButtonActive: {
    backgroundColor: colors.surface2,
  },
  todayIcon: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.8,
    borderColor: colors.text,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayIconText: {
    fontSize: 10,
    fontWeight: '800',
    color: colors.text,
  },
  error: {
    color: colors.destructive,
    fontSize: 13,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 18,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: isDark ? '#00000024' : '#FFFFFFB8',
    shadowColor: colors.success,
    shadowOpacity: isDark ? 0.25 : 0.18,
    shadowRadius: isDark ? 4 : 10,
    shadowOffset: { width: 0, height: isDark ? 0 : 6 },
    elevation: isDark ? 2 : 3,
  },
});
