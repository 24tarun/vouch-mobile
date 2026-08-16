import { memo } from 'react';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

const ALARM_COLOR = '#FBBF24';

interface ReminderAlarmButtonProps {
  enabled: boolean;
  onPress: () => void;
  disabled?: boolean;
}

export const ReminderAlarmButton = memo(function ReminderAlarmButton({
  enabled,
  onPress,
  disabled = false,
}: ReminderAlarmButtonProps) {
  return (
    <TouchableOpacity
      style={[styles.button, disabled && styles.disabled]}
      onPress={onPress}
      activeOpacity={0.72}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={enabled ? 'Disable alarm for reminder' : 'Enable alarm for reminder'}
      accessibilityHint="Alarm reminders use the iOS alarm screen when they fire."
      accessibilityState={{ selected: enabled, disabled }}
    >
      <Ionicons
        name={enabled ? 'alarm' : 'alarm-outline'}
        size={22}
        color={ALARM_COLOR}
      />
    </TouchableOpacity>
  );
});

const styles = StyleSheet.create({
  button: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  disabled: {
    opacity: 0.5,
  },
});
