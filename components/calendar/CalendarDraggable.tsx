import { useMemo, useRef, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

/** Hold this long before a press turns into a drag, so normal scrolling still works. */
export const CALENDAR_LONG_PRESS_MS = 350;

interface CalendarDraggableProps {
  style: StyleProp<ViewStyle>;
  children?: ReactNode;
  /** Short tap. Omit for surfaces that only drag. */
  onTap?: () => void;
  /** Long-press recognised; `y` is the press point within this view. */
  onDragStart: (y: number) => void;
  onDragMove: (dx: number, dy: number, y: number) => void;
  onDragEnd: (cancelled: boolean) => void;
  hitSlop?: number;
  accessibilityLabel?: string;
}

/**
 * Tap to open, press-and-hold then drag to move. The long-press gate lets the
 * surrounding scroll views keep handling ordinary swipes.
 */
export function CalendarDraggable({
  style,
  children,
  onTap,
  onDragStart,
  onDragMove,
  onDragEnd,
  hitSlop,
  accessibilityLabel,
}: CalendarDraggableProps) {
  // The gesture must stay the same object for the whole drag: swapping it
  // mid-gesture (e.g. on a parent re-render) would cancel the drag. Callbacks
  // are read through a ref instead.
  const callbacks = useRef({ onTap, onDragStart, onDragMove, onDragEnd });
  callbacks.current = { onTap, onDragStart, onDragMove, onDragEnd };
  const hasTap = Boolean(onTap);

  const gesture = useMemo(() => {
    const drag = Gesture.Pan()
      .runOnJS(true)
      .activateAfterLongPress(CALENDAR_LONG_PRESS_MS)
      .onStart((event) => callbacks.current.onDragStart(event.y))
      .onUpdate((event) => callbacks.current.onDragMove(event.translationX, event.translationY, event.y))
      .onEnd(() => callbacks.current.onDragEnd(false))
      .onFinalize((_event, success) => {
        if (!success) callbacks.current.onDragEnd(true);
      });
    if (!hasTap) return drag;
    const tap = Gesture.Tap().runOnJS(true).onEnd((_event, success) => {
      if (success) callbacks.current.onTap?.();
    });
    return Gesture.Exclusive(drag, tap);
  }, [hasTap]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={style}
        hitSlop={hitSlop}
        accessible={Boolean(accessibilityLabel)}
        accessibilityRole={onTap ? 'button' : undefined}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={onTap ? 'Double tap for details. Press and hold, then drag to move.' : undefined}
      >
        {children}
      </View>
    </GestureDetector>
  );
}
