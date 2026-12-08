import { useMemo } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';
import { CALENDAR_COLOR_OPTIONS, statusFillColor, type CalendarItem } from '@/lib/calendar/calendar-model';

interface CalendarEventSheetProps {
  item: CalendarItem | null;
  busy: boolean;
  onClose: () => void;
  onColor: (color: string | null) => void;
  onOpenTask: () => void;
  onDelete: () => void;
}

function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function CalendarEventSheet({ item, busy, onClose, onColor, onOpenTask, onDelete }: CalendarEventSheetProps) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const insets = useSafeAreaInsets();
  if (!item) return null;

  const selectedColor = item.colorName ?? 'blue';
  const when = item.isPin
    ? `Due ${formatDay(item.deadlineMs)} · ${formatTime(item.deadlineMs)}`
    : `${formatDay(item.startMs)} · ${formatTime(item.startMs)}–${formatTime(item.endMs)}`;
  const status = item.status.replace(/_/g, ' ').toLowerCase();

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close event details" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.handle} />
        <View style={styles.titleRow}>
          <View style={[styles.statusDot, { backgroundColor: statusFillColor(item.status) }]} />
          <View style={styles.titleText}>
            <Text style={styles.title} numberOfLines={2}>{item.title || '(No title)'}</Text>
            <Text style={styles.meta}>{when}</Text>
            {!item.isPin && Number.isFinite(item.deadlineMs) ? (
              <Text style={styles.subMeta}>
                Due {formatDay(item.deadlineMs)} {formatTime(item.deadlineMs)} · {status}
                {item.isBlock ? ' · time block' : ''}
              </Text>
            ) : (
              <Text style={styles.subMeta}>{status}</Text>
            )}
          </View>
          {busy ? <ActivityIndicator color={colors.accentCyan} /> : null}
        </View>

        <Text style={styles.sectionLabel}>{item.isBlock ? 'Block color' : 'Event color'}</Text>
        <View style={styles.swatches} accessibilityRole="radiogroup">
          {CALENDAR_COLOR_OPTIONS.map((option) => {
            const selected = selectedColor === option.name;
            return (
              <Pressable
                key={option.name}
                disabled={busy}
                onPress={() => onColor(option.name === 'blue' ? null : option.name)}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: busy }}
                accessibilityLabel={option.name === 'purple' ? 'violet' : option.name}
                style={[styles.swatchRing, selected && styles.swatchRingSelected]}
                hitSlop={4}
              >
                <View style={[styles.swatch, { backgroundColor: option.hex }]} />
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.hint}>Press and hold to drag. Drag the bottom edge to change the length.</Text>

        <View style={styles.actions}>
          {item.taskId ? (
            <Pressable style={styles.actionButton} onPress={onOpenTask} accessibilityRole="button">
              <Feather name="external-link" size={16} color={colors.text} />
              <Text style={styles.actionText}>Open task</Text>
            </Pressable>
          ) : <View />}
          <Pressable
            style={[styles.actionButton, styles.deleteButton]}
            onPress={onDelete}
            disabled={busy}
            accessibilityRole="button"
          >
            <Feather name="trash-2" size={16} color={colors.destructive} />
            <Text style={[styles.actionText, styles.deleteText]}>{item.isBlock ? 'Delete block' : 'Delete task'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: Colors, isDark: boolean) => StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: isDark ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.2)',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.borderStrong,
    marginBottom: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 8,
  },
  titleText: {
    flex: 1,
    gap: 3,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.text,
  },
  meta: {
    fontSize: 14,
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  subMeta: {
    fontSize: 12,
    color: colors.textMuted,
  },
  sectionLabel: {
    marginTop: 20,
    marginBottom: 10,
    fontSize: 12,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  swatches: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  swatchRing: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchRingSelected: {
    borderColor: colors.text,
  },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  hint: {
    marginTop: 16,
    fontSize: 12,
    color: colors.textSubtle,
  },
  actions: {
    marginTop: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.surface2,
  },
  deleteButton: {
    backgroundColor: colors.destructiveMuted,
  },
  actionText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  deleteText: {
    color: colors.destructive,
  },
});
