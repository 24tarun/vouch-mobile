import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';
import {
  addLocalDays,
  eventTextColor,
  isSameLocalDay,
  layoutDay,
  minutesIntoDay,
  startOfLocalDay,
  startOfWeekMonday,
  type CalendarItem,
} from '@/lib/calendar/calendar-model';
import {
  previewMove,
  previewPin,
  previewResize,
  selectionRange,
  snapDelta,
  SNAP_MINUTES,
  type DragPreview,
} from '@/lib/calendar/calendar-drag';
import { CalendarDraggable } from '@/components/calendar/CalendarDraggable';

const GUTTER_WIDTH = 26;
const DEFAULT_HOUR_HEIGHT = 56;
/** On first open, size hours so this many fill the visible grid. */
const HOURS_IN_FIRST_VIEW = 8;
const MIN_HOUR_HEIGHT = 36;
const MAX_HOUR_HEIGHT = 480;
/** Above this zoom, single-minute tasks expand from dots into titled chips. */
const PIN_CHIP_HOUR_HEIGHT = 140;
const PIN_CHIP_HEIGHT = 20;
const PIN_DOT_SIZE = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const HEADER_HEIGHT = 34;
/** Days reachable either side of today. */
const DAYS_EACH_SIDE = 730;
const TOTAL_DAYS = DAYS_EACH_SIDE * 2 + 1;
/** Extra columns rendered beyond the viewport so fast flings don't show blanks. */
const RENDER_BUFFER = 7;

export interface CalendarTimelineHandle {
  scrollToDay: (day: Date, animated?: boolean) => void;
}

interface CalendarTimelineProps {
  visibleDays: number;
  items: CalendarItem[];
  onPressItem: (item: CalendarItem) => void;
  /** Fires when the leftmost (mostly) visible day changes. */
  onFirstVisibleDayChange: (day: Date) => void;
  /** Day shown at the left edge on mount. */
  initialDay: Date;
  /** Snap scrolling to whole pages of `visibleDays` (Monday-aligned for weeks). */
  snapToPages?: boolean;
  initialHourHeight?: number;
  onHourHeightChange?: (hourHeight: number) => void;
  /** Dropped after a move or resize; the parent saves it. */
  onMoveCommit: (item: CalendarItem, startMs: number, endMs: number) => void;
  /** A deadline pin was dragged to a new time; the parent confirms the postpone. */
  onPinDrop: (item: CalendarItem, newDeadlineMs: number) => void;
  /** Press-and-hold (and optional drag) on empty grid. */
  onCreateSelection: (startMs: number, endMs: number) => void;
  onInvalidDrop: (message: string) => void;
  /** Range to highlight while the parent's slot picker is open. */
  pendingSelection?: { startMs: number; endMs: number } | null;
}

type DragState =
  | { kind: 'move' | 'resize' | 'pin'; item: CalendarItem; deltaDays: number; deltaSlots: number }
  | { kind: 'create'; dayIndex: number; anchorMinute: number; currentMinute: number; moved: boolean };

/** Pixels of finger travel before a press-and-hold on empty grid counts as a drag. */
const CREATE_DRAG_THRESHOLD_PX = 8;
const RESIZE_HANDLE_HEIGHT = 14;

interface PinGroup {
  minute: number;
  items: CalendarItem[];
}

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Approximate advance width of an 11pt bold character, used to avoid mid-word wraps. */
const EVENT_CHAR_WIDTH = 6.6;

/**
 * iOS wraps a word that doesn't fit by splitting it mid-word. When the longest
 * word can't fit on a line, show a single ellipsized line instead.
 */
function titleLineCount(title: string, textWidth: number, maxLines: number): number {
  const longestWord = title.split(/\s+/).reduce((longest, word) => Math.max(longest, word.length), 0);
  return longestWord * EVENT_CHAR_WIDTH > textWidth ? 1 : maxLines;
}

/** Gutter label: bare hour ("8", "14"); sub-hour marks show only minutes (":30"). */
function gutterLabel(minutes: number): string {
  const minute = minutes % 60;
  return minute === 0 ? String(minutes / 60) : `:${String(minute).padStart(2, '0')}`;
}

function timeLabel(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Gridline step in minutes for the current zoom: hours, then halves, then quarters. */
function gridStepMinutes(hourHeight: number): number {
  if (hourHeight >= 240) return 15;
  if (hourHeight >= 120) return 30;
  return 60;
}

function groupPins(items: CalendarItem[], day: Date): PinGroup[] {
  const dayStart = startOfLocalDay(day).getTime();
  const dayEnd = dayStart + DAY_MS;
  const groups = new Map<number, CalendarItem[]>();
  for (const item of items) {
    if (!item.isPin || item.startMs < dayStart || item.startMs >= dayEnd) continue;
    const minute = Math.floor((item.startMs - dayStart) / 60_000);
    const list = groups.get(minute) ?? [];
    list.push(item);
    groups.set(minute, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([minute, list]) => ({ minute, items: list.sort((a, b) => a.title.localeCompare(b.title)) }));
}

export const CalendarTimeline = memo(forwardRef<CalendarTimelineHandle, CalendarTimelineProps>(function CalendarTimeline(
  {
    visibleDays,
    items,
    onPressItem,
    onFirstVisibleDayChange,
    initialDay,
    snapToPages = false,
    initialHourHeight,
    onHourHeightChange,
    onMoveCommit,
    onPinDrop,
    onCreateSelection,
    onInvalidDrop,
    pendingSelection,
  },
  ref,
) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const { width } = useWindowDimensions();
  const now = useNow();

  // Day 0 of the scrollable strip; fixed for the lifetime of the screen.
  // Monday-aligned so week pages snap to Monday–Sunday.
  const [baseDay] = useState(() => startOfWeekMonday(addLocalDays(new Date(), -DAYS_EACH_SIDE)));
  const columnWidth = (width - GUTTER_WIDTH) / visibleDays;
  const dayAt = useCallback((index: number) => addLocalDays(baseDay, index), [baseDay]);
  const indexOf = useCallback(
    (day: Date) => Math.round((startOfLocalDay(day).getTime() - baseDay.getTime()) / DAY_MS),
    [baseDay],
  );

  const [initialIndex] = useState(() => indexOf(initialDay));
  const [firstIndex, setFirstIndex] = useState(initialIndex);
  const scrollX = useSharedValue(initialIndex * columnWidth);
  const lastReportedIndex = useSharedValue(initialIndex);
  const horizontalRef = useAnimatedRef<Animated.ScrollView>();
  const verticalRef = useRef<ScrollView>(null);
  const didInitialVerticalScroll = useRef(false);

  const [hourHeight, setHourHeight] = useState(initialHourHeight ?? DEFAULT_HOUR_HEIGHT);
  const [pinching, setPinching] = useState(false);
  const scrollYRef = useRef(0);
  const pinchStartRef = useRef({ hourHeight: initialHourHeight ?? DEFAULT_HOUR_HEIGHT, focalMinute: 0, focalY: 0 });

  useImperativeHandle(ref, () => ({
    scrollToDay: (day, animated = true) => {
      const target = snapToPages && visibleDays === 7 ? startOfWeekMonday(day) : day;
      const index = Math.max(0, Math.min(TOTAL_DAYS - visibleDays, indexOf(target)));
      horizontalRef.current?.scrollTo({ x: index * columnWidth, animated });
    },
  }), [columnWidth, horizontalRef, indexOf, snapToPages, visibleDays]);

  const handleIndexChange = useCallback((index: number) => {
    setFirstIndex(index);
    onFirstVisibleDayChange(dayAt(index));
  }, [dayAt, onFirstVisibleDayChange]);

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollX.value = event.contentOffset.x;
      // Round so a day counts as "first" once it's more than half on screen.
      const index = Math.round(event.contentOffset.x / columnWidth);
      if (index !== lastReportedIndex.value) {
        lastReportedIndex.value = index;
        runOnJS(handleIndexChange)(index);
      }
    },
  }, [columnWidth, handleIndexChange]);

  const headerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -scrollX.value }],
  }));

  // Pinch zooms the hour scale around the fingers, keeping the time under
  // them fixed on screen.
  const onPinchStart = useCallback((focalY: number) => {
    setPinching(true);
    pinchStartRef.current = {
      hourHeight,
      focalY,
      focalMinute: ((scrollYRef.current + focalY) / hourHeight) * 60,
    };
  }, [hourHeight]);

  const onPinchUpdate = useCallback((scale: number) => {
    const start = pinchStartRef.current;
    const next = Math.max(MIN_HOUR_HEIGHT, Math.min(MAX_HOUR_HEIGHT, start.hourHeight * scale));
    setHourHeight(next);
    onHourHeightChange?.(next);
    const y = Math.max(0, (start.focalMinute / 60) * next - start.focalY);
    scrollYRef.current = y;
    verticalRef.current?.scrollTo({ y, animated: false });
  }, [onHourHeightChange]);

  const onPinchEnd = useCallback(() => setPinching(false), []);

  const pinch = useMemo(
    () => Gesture.Pinch()
      .runOnJS(true)
      .onStart((event) => onPinchStart(event.focalY))
      .onUpdate((event) => onPinchUpdate(event.scale))
      .onFinalize(onPinchEnd),
    [onPinchEnd, onPinchStart, onPinchUpdate],
  );

  const renderedIndices = useMemo(() => {
    const start = Math.max(0, firstIndex - RENDER_BUFFER);
    const end = Math.min(TOTAL_DAYS - 1, firstIndex + visibleDays + RENDER_BUFFER);
    return Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
  }, [firstIndex, visibleDays]);

  const columns = useMemo(() => {
    const ranged = items.filter((item) => !item.isPin);
    return renderedIndices.map((index) => {
      const day = dayAt(index);
      return { index, day, segments: layoutDay(ranged, day, 0), pins: groupPins(items, day) };
    });
  }, [dayAt, items, renderedIndices]);

  // --- Drag to move / resize / postpone / create (mirrors vouch-web WeekGrid) ---
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const setDragState = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };
  const slotPx = hourHeight / (60 / SNAP_MINUTES);

  const previewFor = (state: Extract<DragState, { item: CalendarItem }>): DragPreview => {
    if (state.kind === 'pin') return previewPin(state.item, state.deltaDays, state.deltaSlots);
    if (state.kind === 'resize') return previewResize(state.item, state.deltaSlots);
    return previewMove(state.item, state.deltaDays, state.deltaSlots);
  };

  const startItemDrag = (kind: 'move' | 'resize' | 'pin', item: CalendarItem) => {
    const lock = kind === 'pin' ? item.pinLockReason : item.moveLockReason;
    if (lock) {
      onInvalidDrop(lock);
      return;
    }
    setDragState({ kind, item, deltaDays: 0, deltaSlots: 0 });
  };

  const moveItemDrag = (dx: number, dy: number) => {
    const current = dragRef.current;
    if (!current || current.kind === 'create') return;
    const deltaSlots = snapDelta(dy, slotPx);
    const deltaDays = current.kind === 'resize' ? 0 : snapDelta(dx, columnWidth);
    if (deltaSlots !== current.deltaSlots || deltaDays !== current.deltaDays) {
      setDragState({ ...current, deltaSlots, deltaDays });
    }
  };

  const endItemDrag = (cancelled: boolean) => {
    const current = dragRef.current;
    if (!current || current.kind === 'create') return;
    setDragState(null);
    if (cancelled) return;
    const preview = previewFor(current);
    if (current.kind === 'pin') {
      if (preview.startMs === current.item.deadlineMs) return;
      if (preview.error) onInvalidDrop(preview.error);
      else onPinDrop(current.item, preview.startMs);
      return;
    }
    if (preview.startMs === current.item.startMs && preview.endMs === current.item.endMs) return;
    if (preview.error && current.kind === 'move') {
      onInvalidDrop(preview.error);
      return;
    }
    onMoveCommit(current.item, preview.startMs, preview.endMs);
  };

  const startCreate = (dayIndex: number, y: number) => {
    const minute = (y / hourHeight) * 60;
    setDragState({ kind: 'create', dayIndex, anchorMinute: minute, currentMinute: minute, moved: false });
  };

  const moveCreate = (_dx: number, dy: number, y: number) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'create') return;
    const currentMinute = (y / hourHeight) * 60;
    const moved = current.moved || Math.abs(dy) > CREATE_DRAG_THRESHOLD_PX;
    const slotChanged = Math.floor(currentMinute / SNAP_MINUTES) !== Math.floor(current.currentMinute / SNAP_MINUTES);
    if (slotChanged || moved !== current.moved) setDragState({ ...current, currentMinute, moved });
  };

  const endCreate = (cancelled: boolean) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'create') return;
    setDragState(null);
    if (cancelled) return;
    const range = selectionRange(dayAt(current.dayIndex), current.anchorMinute, current.currentMinute, current.moved);
    onCreateSelection(range.startMs, range.endMs);
  };

  // Where the drag (or pending selection) would land, in day-column terms.
  const dropPreview = useMemo(() => {
    let range: { startMs: number; endMs: number; error: string | null; isPin: boolean } | null = null;
    if (drag?.kind === 'create') {
      const selection = selectionRange(dayAt(drag.dayIndex), drag.anchorMinute, drag.currentMinute, drag.moved);
      range = { ...selection, error: null, isPin: false };
    } else if (drag) {
      range = { ...previewFor(drag), isPin: drag.kind === 'pin' };
    } else if (pendingSelection) {
      range = { ...pendingSelection, error: null, isPin: false };
    }
    if (!range) return null;
    const dayStart = startOfLocalDay(new Date(range.startMs));
    const startMin = (range.startMs - dayStart.getTime()) / 60_000;
    const endMin = Math.min(24 * 60, (range.endMs - dayStart.getTime()) / 60_000);
    const label = range.isPin
      ? `Due ${timeLabel(Math.round(startMin))}`
      : `${timeLabel(Math.round(startMin))}–${timeLabel(Math.round(endMin) % (24 * 60))}`;
    return { dayIndex: indexOf(dayStart), startMin, endMin, error: range.error, isPin: range.isPin, label };
    // previewFor only reads its argument.

  }, [drag, pendingSelection, dayAt, indexOf]);
  const draggedKey = drag && drag.kind !== 'create' ? drag.item.key : null;
  const scrollLocked = pinching || drag !== null;

  const handleVerticalLayout = (event: LayoutChangeEvent) => {
    if (didInitialVerticalScroll.current) return;
    didInitialVerticalScroll.current = true;
    // Without a carried-over zoom, fit HOURS_IN_FIRST_VIEW hours on screen.
    const fitted = initialHourHeight ?? Math.max(
      MIN_HOUR_HEIGHT,
      Math.min(MAX_HOUR_HEIGHT, event.nativeEvent.layout.height / HOURS_IN_FIRST_VIEW),
    );
    if (fitted !== hourHeight) {
      setHourHeight(fitted);
      onHourHeightChange?.(fitted);
    }
    // The first view starts at midnight; scroll down for later hours.
    scrollYRef.current = 0;
  };

  const contentWidth = TOTAL_DAYS * columnWidth;
  const dayHeight = hourHeight * 24;
  const step = gridStepMinutes(hourHeight);
  const gridMinutes = useMemo(
    () => Array.from({ length: (24 * 60) / step }, (_, index) => index * step),
    [step],
  );
  const showPinChips = hourHeight >= PIN_CHIP_HOUR_HEIGHT;

  return (
    <View style={styles.root}>
      <View style={styles.dayHeader}>
        <View style={{ width: GUTTER_WIDTH }} />
        <View style={styles.viewport}>
          <Animated.View style={[{ width: contentWidth, height: HEADER_HEIGHT }, headerStyle]}>
            {columns.map(({ index, day }) => {
              const isToday = isSameLocalDay(day, now);
              return (
                <View
                  key={index}
                  style={[styles.dayHeaderCell, { left: index * columnWidth, width: columnWidth }]}
                  accessibilityLabel={day.toDateString()}
                >
                  <Text style={[styles.dateText, isToday && styles.dateTextToday]}>{day.getDate()}</Text>
                  <Text style={[styles.weekdayText, isToday && styles.weekdayTextToday]}>
                    {day.toLocaleDateString(undefined, { weekday: visibleDays >= 7 ? 'narrow' : 'short' })}
                  </Text>
                </View>
              );
            })}
          </Animated.View>
        </View>
      </View>

      <GestureDetector gesture={pinch}>
        <ScrollView
          ref={verticalRef}
          style={styles.flex}
          scrollEnabled={!scrollLocked}
          onLayout={handleVerticalLayout}
          onScroll={(event) => { scrollYRef.current = event.nativeEvent.contentOffset.y; }}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.gridRow, { height: dayHeight + 24 }]}>
            <View style={{ width: GUTTER_WIDTH }}>
              {gridMinutes.slice(1).map((minute) => (
                <Text
                  key={minute}
                  style={[
                    styles.hourLabel,
                    minute % 60 !== 0 && styles.subHourLabel,
                    { top: (minute / 60) * hourHeight - 6 },
                  ]}
                >
                  {gutterLabel(minute)}
                </Text>
              ))}
            </View>

            <Animated.ScrollView
              ref={horizontalRef}
              horizontal
              style={styles.flex}
              scrollEnabled={!scrollLocked}
              contentOffset={{ x: initialIndex * columnWidth, y: 0 }}
              onScroll={scrollHandler}
              scrollEventThrottle={16}
              showsHorizontalScrollIndicator={false}
              decelerationRate={snapToPages ? 'fast' : 'normal'}
              snapToInterval={snapToPages ? columnWidth * visibleDays : undefined}
              disableIntervalMomentum={snapToPages}
              directionalLockEnabled
            >
              <View style={{ width: contentWidth, height: dayHeight }}>
                {columns.map(({ index, day, segments, pins }) => {
                  const isToday = isSameLocalDay(day, now);
                  return (
                    <View
                      key={index}
                      style={[styles.dayColumn, { left: index * columnWidth, width: columnWidth, height: dayHeight }]}
                    >
                      <CalendarDraggable
                        style={StyleSheet.absoluteFill}
                        onDragStart={(y) => startCreate(index, y)}
                        onDragMove={moveCreate}
                        onDragEnd={endCreate}
                      />
                      {gridMinutes.map((minute) => (
                        <View
                          key={minute}
                          pointerEvents="none"
                          style={[
                            styles.gridLine,
                            minute % 60 !== 0 && styles.subGridLine,
                            { top: (minute / 60) * hourHeight },
                          ]}
                        />
                      ))}

                      {segments.map((segment) => {
                        const { item } = segment;
                        const top = (segment.startMin / 60) * hourHeight;
                        const height = Math.max(16, ((segment.endMin - segment.startMin) / 60) * hourHeight - 2);
                        const slotWidth = (columnWidth - 3) / segment.columns;
                        const left = 1 + segment.column * slotWidth;
                        // Only the segment holding the real end can be stretched.
                        const showsEnd = segment.endMin >= (item.endMs - startOfLocalDay(day).getTime()) / 60_000;
                        const canResize = !item.moveLockReason && showsEnd && height >= RESIZE_HANDLE_HEIGHT * 2;
                        return [
                          <CalendarDraggable
                            key={item.key}
                            onTap={() => onPressItem(item)}
                            onDragStart={() => startItemDrag('move', item)}
                            onDragMove={moveItemDrag}
                            onDragEnd={endItemDrag}
                            accessibilityLabel={item.title}
                            style={[
                              styles.event,
                              {
                                top: top + 1,
                                height,
                                left,
                                width: slotWidth - 1,
                                backgroundColor: item.color,
                              },
                              draggedKey === item.key && styles.dragSource,
                            ]}
                          >
                            <Text
                              style={[styles.eventTitle, { color: eventTextColor(item.color) }]}
                              numberOfLines={titleLineCount(item.title || '(No title)', slotWidth - 9, Math.max(1, Math.floor(height / 14)))}
                              ellipsizeMode="tail"
                            >
                              {item.title || '(No title)'}
                            </Text>
                          </CalendarDraggable>,
                          canResize ? (
                            <CalendarDraggable
                              key={`${item.key}:resize`}
                              onTap={() => onPressItem(item)}
                              onDragStart={() => startItemDrag('resize', item)}
                              onDragMove={moveItemDrag}
                              onDragEnd={endItemDrag}
                              style={[
                                styles.resizeHandle,
                                { top: top + 1 + height - RESIZE_HANDLE_HEIGHT, left, width: slotWidth - 1 },
                              ]}
                            >
                              <View style={styles.resizeGrip} />
                            </CalendarDraggable>
                          ) : null,
                        ];
                      })}

                      {pins.map((group) => {
                        const y = (group.minute / 60) * hourHeight;
                        if (showPinChips) {
                          const chipWidth = (columnWidth - 3) / group.items.length;
                          return group.items.map((item, slot) => (
                            <CalendarDraggable
                              key={item.key}
                              onTap={() => onPressItem(item)}
                              onDragStart={() => startItemDrag('pin', item)}
                              onDragMove={moveItemDrag}
                              onDragEnd={endItemDrag}
                              accessibilityLabel={`${item.title}, due ${timeLabel(group.minute)}`}
                              style={[
                                styles.pinChip,
                                {
                                  top: y - PIN_CHIP_HEIGHT / 2,
                                  left: 1 + slot * chipWidth,
                                  width: chipWidth - 2,
                                  backgroundColor: item.color,
                                },
                                draggedKey === item.key && styles.dragSource,
                              ]}
                            >
                              <Text style={[styles.pinChipText, { color: eventTextColor(item.color) }]} numberOfLines={1}>
                                {item.title || '(No title)'}
                              </Text>
                            </CalendarDraggable>
                          ));
                        }
                        return group.items.map((item, slot) => (
                          <CalendarDraggable
                            key={item.key}
                            onTap={() => onPressItem(item)}
                            onDragStart={() => startItemDrag('pin', item)}
                            onDragMove={moveItemDrag}
                            onDragEnd={endItemDrag}
                            hitSlop={8}
                            accessibilityLabel={`${item.title}, due ${timeLabel(group.minute)}`}
                            style={[
                              styles.pinDot,
                              {
                                top: y - PIN_DOT_SIZE / 2,
                                left: 4 + slot * (PIN_DOT_SIZE + 3),
                                backgroundColor: item.color,
                              },
                              draggedKey === item.key && styles.dragSource,
                            ]}
                          />
                        ));
                      })}

                      {dropPreview && dropPreview.dayIndex === index ? (
                        dropPreview.isPin ? (
                          <View
                            pointerEvents="none"
                            style={[styles.pinPreview, { top: (dropPreview.startMin / 60) * hourHeight - 11 }]}
                          >
                            <Text style={[styles.previewLabel, dropPreview.error && styles.previewLabelError]}>{dropPreview.label}</Text>
                          </View>
                        ) : (
                          <View
                            pointerEvents="none"
                            style={[
                              styles.dropPreview,
                              dropPreview.error && styles.dropPreviewError,
                              {
                                top: (dropPreview.startMin / 60) * hourHeight + 1,
                                height: Math.max(16, ((dropPreview.endMin - dropPreview.startMin) / 60) * hourHeight - 2),
                              },
                            ]}
                          >
                            <Text style={[styles.previewLabel, dropPreview.error && styles.previewLabelError]} numberOfLines={1}>
                              {dropPreview.error ?? dropPreview.label}
                            </Text>
                          </View>
                        )
                      ) : null}

                      {isToday ? (
                        <View
                          pointerEvents="none"
                          style={[styles.nowLine, { top: (minutesIntoDay(now) / 60) * hourHeight }]}
                        >
                          <View style={styles.nowDot} />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            </Animated.ScrollView>
          </View>
        </ScrollView>
      </GestureDetector>
    </View>
  );
}));

const makeStyles = (colors: Colors, isDark: boolean) => StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  viewport: {
    flex: 1,
    overflow: 'hidden',
  },
  dayHeader: {
    flexDirection: 'row',
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderStrong,
    shadowColor: '#000',
    shadowOpacity: isDark ? 0.4 : 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    zIndex: 1,
  },
  dayHeaderCell: {
    position: 'absolute',
    top: 0,
    height: HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderStrong,
  },
  weekdayText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.textMuted,
  },
  weekdayTextToday: {
    color: colors.accentCyan,
    fontWeight: '700',
  },
  dateText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  dateTextToday: {
    color: colors.accentCyan,
    fontWeight: '700',
  },
  gridRow: {
    flexDirection: 'row',
  },
  hourLabel: {
    position: 'absolute',
    right: 4,
    fontSize: 10,
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  subHourLabel: {
    fontSize: 9,
    color: colors.textSubtle,
  },
  dayColumn: {
    position: 'absolute',
    top: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderStrong,
  },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderStrong,
  },
  subGridLine: {
    backgroundColor: colors.border,
  },
  event: {
    position: 'absolute',
    borderRadius: 5,
    paddingHorizontal: 4,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  eventTitle: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '700',
  },
  dragSource: {
    opacity: 0.35,
  },
  resizeHandle: {
    position: 'absolute',
    height: RESIZE_HANDLE_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resizeGrip: {
    width: 18,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(11,18,32,0.45)',
  },
  dropPreview: {
    position: 'absolute',
    left: 1,
    right: 2,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: colors.accentCyan,
    backgroundColor: `${colors.accentCyan}33`,
    paddingHorizontal: 4,
    paddingTop: 2,
  },
  dropPreviewError: {
    borderColor: colors.destructive,
    backgroundColor: `${colors.destructive}26`,
  },
  pinPreview: {
    position: 'absolute',
    left: 2,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    justifyContent: 'center',
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.accentCyan,
  },
  previewLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.text,
  },
  previewLabelError: {
    color: colors.destructive,
  },
  pinDot: {
    position: 'absolute',
    width: PIN_DOT_SIZE,
    height: PIN_DOT_SIZE,
    borderRadius: PIN_DOT_SIZE / 2,
    borderWidth: 1,
    borderColor: colors.bg,
  },
  pinChip: {
    position: 'absolute',
    height: PIN_CHIP_HEIGHT,
    borderRadius: PIN_CHIP_HEIGHT / 2,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  pinChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  nowLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
    marginTop: -1,
    backgroundColor: colors.text,
  },
  nowDot: {
    position: 'absolute',
    left: -6,
    top: -5,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.text,
  },
});
