import type { RefObject } from 'react';
import { useMemo } from 'react';
import { Feather } from '@expo/vector-icons';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { useTheme } from '@/lib/ThemeContext';
import { type Colors, radius, spacing, typography } from '@/lib/theme';

export interface TaskDetailSubtask {
  id: string;
  title: string;
  is_completed: boolean;
  completed_at: string | null;
}

interface TaskDetailSubtasksProps {
  subtasks: TaskDetailSubtask[];
  editable: boolean;
  draft: string;
  inputRef: RefObject<TextInput | null>;
  onDraftChange: (value: string) => void;
  onAdd: () => void;
  onToggle: (subtask: TaskDetailSubtask) => void;
  onDelete: (subtaskId: string) => void;
  maxSubtasks: number;
}

export function TaskDetailSubtasks({
  subtasks,
  editable,
  draft,
  inputRef,
  onDraftChange,
  onAdd,
  onToggle,
  onDelete,
  maxSubtasks,
}: TaskDetailSubtasksProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  if (!editable && subtasks.length === 0) return null;

  return (
    <View style={styles.block} testID="task-detail-subtasks">
      {subtasks.map((subtask) => (
        <View key={subtask.id} style={styles.itemRow}>
          {editable ? (
            <TouchableOpacity
              onPress={() => onToggle(subtask)}
              style={[styles.circle, subtask.is_completed && styles.circleCompleted]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.7}
              accessibilityLabel={subtask.is_completed ? 'Mark subtask incomplete' : 'Mark subtask complete'}
            >
              {subtask.is_completed ? <Feather name="check" size={11} color={colors.success} /> : null}
            </TouchableOpacity>
          ) : (
            <View
              style={[styles.circle, subtask.is_completed && styles.circleCompleted]}
              accessibilityLabel={subtask.is_completed ? 'Completed subtask' : 'Incomplete subtask'}
            >
              {subtask.is_completed ? <Feather name="check" size={11} color={colors.success} /> : null}
            </View>
          )}
          <Text style={[styles.title, subtask.is_completed && styles.titleCompleted]}>
            {subtask.title}
          </Text>
          {editable ? (
            <TouchableOpacity
              onPress={() => onDelete(subtask.id)}
              activeOpacity={0.7}
              accessibilityLabel="Delete subtask"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.deleteCircle}
            >
              <Feather name="trash-2" size={14} color={colors.destructive} />
            </TouchableOpacity>
          ) : null}
        </View>
      ))}
      {editable && subtasks.length < maxSubtasks ? (
        <View style={styles.addRow}>
          <TouchableOpacity
            onPress={onAdd}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            activeOpacity={0.6}
            accessibilityLabel="Add subtask"
          >
            <Feather name="plus" size={16} color={colors.textMuted} />
          </TouchableOpacity>
          <TextInput
            ref={inputRef}
            style={styles.input}
            placeholder="Add subtask..."
            placeholderTextColor={colors.textMuted}
            value={draft}
            onChangeText={onDraftChange}
            returnKeyType="done"
            blurOnSubmit={false}
            onSubmitEditing={onAdd}
          />
          {draft.trim().length > 0 ? (
            <TouchableOpacity
              onPress={onAdd}
              activeOpacity={0.7}
              accessibilityLabel="Confirm subtask"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.confirmCircle}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  block: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    paddingHorizontal: spacing.md,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 11,
    gap: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  circle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 2,
  },
  circleCompleted: {
    borderColor: colors.success,
    backgroundColor: colors.successMuted,
  },
  title: {
    flex: 1,
    fontSize: typography.sm,
    color: colors.text,
    lineHeight: 20,
  },
  titleCompleted: {
    textDecorationLine: 'line-through',
    color: colors.textMuted,
  },
  deleteCircle: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 2,
  },
  confirmCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.success,
    borderWidth: 1,
    borderColor: '#00000024',
    flexShrink: 0,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  input: {
    flex: 1,
    fontSize: typography.sm,
    color: colors.text,
    paddingVertical: 0,
  },
});
