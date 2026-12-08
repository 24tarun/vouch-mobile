import { useMemo } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';

export type CalendarViewMode = 'day' | '3day' | 'week' | 'month';

export const CALENDAR_VIEW_OPTIONS: { mode: CalendarViewMode; label: string }[] = [
  { mode: 'day', label: 'Day' },
  { mode: '3day', label: '3 days' },
  { mode: 'week', label: 'Week' },
  { mode: 'month', label: 'Month' },
];

interface CalendarViewMenuProps {
  visible: boolean;
  mode: CalendarViewMode;
  /** Distance from the top of the safe area to where the menu should hang. */
  topOffset: number;
  onSelect: (mode: CalendarViewMode) => void;
  onClose: () => void;
}

export function CalendarViewMenu({ visible, mode, topOffset, onSelect, onClose }: CalendarViewMenuProps) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close calendar views">
        <View style={[styles.panel, { top: insets.top + topOffset }]}>
          {CALENDAR_VIEW_OPTIONS.map((option) => {
            const selected = option.mode === mode;
            return (
              <Pressable
                key={option.mode}
                style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
                onPress={() => onSelect(option.mode)}
                accessibilityRole="menuitem"
                accessibilityState={{ selected }}
              >
                <Text style={[styles.itemText, selected && styles.itemTextSelected]}>{option.label}</Text>
                {selected ? <Feather name="check" size={18} color={colors.accentCyan} /> : null}
              </Pressable>
            );
          })}
        </View>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (colors: Colors, isDark: boolean) => StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: isDark ? 'rgba(0,0,0,0.35)' : 'rgba(15,23,42,0.12)',
  },
  panel: {
    position: 'absolute',
    right: 14,
    width: 200,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOpacity: isDark ? 0.5 : 0.15,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 13,
  },
  itemPressed: {
    backgroundColor: colors.surface2,
  },
  itemText: {
    fontSize: 16,
    color: colors.text,
  },
  itemTextSelected: {
    fontWeight: '700',
    color: colors.accentCyan,
  },
});
