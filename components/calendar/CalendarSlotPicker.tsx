import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { type Colors } from '@/lib/theme';
import { useTheme } from '@/lib/ThemeContext';
import { statusFillColor } from '@/lib/calendar/calendar-model';
import { updateEventRange } from '@/lib/calendar/calendar-mutations';
import {
  createCalendarTask,
  defaultCalendarDeadline,
  MAX_CALENDAR_SUBTASKS,
} from '@/lib/calendar/createCalendarTask';

export interface PlannableTask {
  id: string;
  title: string;
  status: string;
  deadline: string;
}

export interface SlotRange {
  startMs: number;
  endMs: number;
}

interface CalendarSlotPickerProps {
  selection: SlotRange | null;
  /** Start/end edited in the composer; keeps the grid highlight in sync. */
  onRangeChange: (range: SlotRange) => void;
  onPickExisting: (task: PlannableTask, range: SlotRange) => void;
  onCreated: (title: string) => void;
  onClose: () => void;
}

type PickerField = 'start' | 'end' | 'deadline';

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDue(ms: number): string {
  return `${new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${formatTime(ms)}`;
}

/** Put the time-of-day of `time` onto the slot's day; an end of 00:00 means midnight after it. */
function onSlotDay(slotStartMs: number, time: Date, isEnd: boolean): number {
  const result = new Date(slotStartMs);
  result.setHours(time.getHours(), time.getMinutes(), 0, 0);
  if (isEnd && time.getHours() === 0 && time.getMinutes() === 0) result.setDate(result.getDate() + 1);
  return result.getTime();
}

/** Open, non-strict tasks with a deadline ahead — the same set vouch-web offers. */
async function fetchPlannableTasks(userId: string): Promise<PlannableTask[]> {
  const { data, error } = await supabase.from('tasks')
    .select('id, title, status, deadline')
    .eq('user_id', userId)
    .in('status', ['ACTIVE', 'POSTPONED'])
    .eq('is_strict', false)
    .gt('deadline', new Date().toISOString())
    .order('deadline', { ascending: true })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as PlannableTask[];
}

/**
 * Task composer for an empty calendar slot, ported from vouch-web's
 * BlockTaskPicker: title, subtasks, start/end, accountability deadline, or
 * attach an existing task to the slot instead.
 */
export function CalendarSlotPicker({ selection, onRangeChange, onPickExisting, onCreated, onClose }: CalendarSlotPickerProps) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const visible = selection !== null;

  const [title, setTitle] = useState('');
  const [subtasks, setSubtasks] = useState<string[]>([]);
  const [deadlineMs, setDeadlineMs] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedTaskId, setSavedTaskId] = useState<string>();
  const [attaching, setAttaching] = useState(false);
  const [androidPicker, setAndroidPicker] = useState<PickerField | null>(null);
  const [tasks, setTasks] = useState<PlannableTask[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const subtaskRefs = useRef<(TextInput | null)[]>([]);
  const openedFor = useRef<number | null>(null);

  // Reset the draft each time the composer opens for a new slot.
  useEffect(() => {
    if (!selection) {
      openedFor.current = null;
      return;
    }
    if (openedFor.current !== null) return;
    openedFor.current = selection.startMs;
    setTitle('');
    setSubtasks([]);
    setDeadlineMs(defaultCalendarDeadline(selection.endMs).getTime());
    setSaving(false);
    setError(null);
    setSavedTaskId(undefined);
    setAttaching(false);
    setQuery('');
  }, [selection]);

  useEffect(() => {
    if (!attaching || !user || tasks) return;
    let cancelled = false;
    fetchPlannableTasks(user.id)
      .then((rows) => { if (!cancelled) setTasks(rows); })
      .catch((loadFailure: Error) => { if (!cancelled) setLoadError(loadFailure.message || 'Could not load tasks.'); });
    return () => { cancelled = true; };
  }, [attaching, user, tasks]);

  useEffect(() => {
    if (!visible) {
      setTasks(null);
      setLoadError(null);
    }
  }, [visible]);

  const eligible = useMemo(() => {
    if (!selection) return [];
    const needle = query.trim().toLowerCase();
    return (tasks ?? [])
      .filter((task) => Date.parse(task.deadline) >= selection.endMs)
      .filter((task) => !needle || task.title.toLowerCase().includes(needle));
  }, [query, selection, tasks]);
  const tooLate = useMemo(
    () => (selection ? (tasks ?? []).filter((task) => Date.parse(task.deadline) < selection.endMs).length : 0),
    [selection, tasks],
  );

  if (!selection) return null;
  const locked = saving || Boolean(savedTaskId);
  const durationMinutes = Math.round((selection.endMs - selection.startMs) / 60_000);
  const dayLabel = new Date(selection.startMs).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  const setRange = (field: 'start' | 'end', time: Date) => {
    const next = field === 'start'
      ? { startMs: onSlotDay(selection.startMs, time, false), endMs: selection.endMs }
      : { startMs: selection.startMs, endMs: onSlotDay(selection.startMs, time, true) };
    if (next.endMs <= next.startMs) {
      setError('End time must be after the start time.');
      return;
    }
    setError(null);
    onRangeChange(next);
  };

  const handlePicker = (field: PickerField) => (event: DateTimePickerEvent, value?: Date) => {
    if (Platform.OS === 'android') setAndroidPicker(null);
    if (event.type !== 'set' || !value) return;
    if (field === 'deadline') {
      const next = new Date(value);
      next.setSeconds(0, 0);
      setDeadlineMs(next.getTime());
    } else {
      setRange(field, value);
    }
  };

  const renderPicker = (field: PickerField, value: number, mode: 'time' | 'datetime', label: string) => {
    if (Platform.OS === 'ios') {
      return (
        <DateTimePicker
          value={new Date(value)}
          mode={mode}
          display="compact"
          minuteInterval={field === 'deadline' ? 1 : 5}
          minimumDate={field === 'deadline' ? new Date() : undefined}
          onChange={handlePicker(field)}
          disabled={field === 'deadline' ? locked : saving}
          themeVariant={isDark ? 'dark' : 'light'}
          accessibilityLabel={label}
        />
      );
    }
    return (
      <Pressable
        style={styles.androidPickerButton}
        onPress={() => setAndroidPicker(field)}
        disabled={field === 'deadline' ? locked : saving}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <Text style={styles.androidPickerText}>{mode === 'time' ? formatTime(value) : formatDue(value)}</Text>
      </Pressable>
    );
  };

  const addSubtask = () => {
    if (subtasks.length >= MAX_CALENDAR_SUBTASKS) return;
    const index = subtasks.length;
    setSubtasks((current) => [...current, '']);
    requestAnimationFrame(() => subtaskRefs.current[index]?.focus());
  };

  const save = async () => {
    if (saving || !title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      if (savedTaskId) {
        // The task exists; only placing it on the calendar failed last time.
        const retry = await updateEventRange(savedTaskId, selection.startMs, selection.endMs);
        if (retry.error) setError(retry.error);
        else onCreated(title.trim());
        return;
      }
      const result = await createCalendarTask({ title, subtasks, deadlineMs, ...selection });
      if (result.taskId) setSavedTaskId(result.taskId);
      if (result.error) setError(result.error);
      else onCreated(title.trim());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not create task. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => { if (!saving) onClose(); }}>
      <Pressable style={styles.backdrop} onPress={() => { if (!saving) onClose(); }} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
          <View style={styles.headerRow}>
            <Text style={styles.headerLabel}>New task</Text>
            <Pressable onPress={onClose} disabled={saving} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close task composer">
              <Feather name="x" size={20} color={colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <TextInput
              autoFocus
              value={title}
              onChangeText={setTitle}
              editable={!locked}
              placeholder="Task title"
              placeholderTextColor={colors.inputPlaceholder}
              maxLength={500}
              style={styles.titleInput}
              returnKeyType="done"
              accessibilityLabel="Task title"
            />

            <View style={styles.subtasks}>
              {subtasks.map((subtask, index) => (
                <View key={index} style={styles.subtaskRow}>
                  <Feather name="circle" size={13} color={colors.textSubtle} />
                  <TextInput
                    ref={(element) => { subtaskRefs.current[index] = element; }}
                    value={subtask}
                    editable={!locked}
                    onChangeText={(value) => setSubtasks((current) => current.map((entry, row) => (row === index ? value : entry)))}
                    onSubmitEditing={addSubtask}
                    placeholder="Add a subtask"
                    placeholderTextColor={colors.inputPlaceholder}
                    maxLength={500}
                    style={styles.subtaskInput}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    accessibilityLabel={`Subtask ${index + 1}`}
                  />
                  <Pressable
                    disabled={locked}
                    onPress={() => setSubtasks((current) => current.filter((_, row) => row !== index))}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove subtask ${index + 1}`}
                  >
                    <Feather name="x" size={14} color={colors.textMuted} />
                  </Pressable>
                </View>
              ))}
              <Pressable
                style={styles.addSubtask}
                disabled={locked || subtasks.length >= MAX_CALENDAR_SUBTASKS}
                onPress={addSubtask}
                accessibilityRole="button"
              >
                <Feather name="plus" size={14} color={colors.textMuted} />
                <Text style={styles.addSubtaskText}>Add subtask</Text>
              </Pressable>
            </View>

            <View style={styles.fieldRow}>
              <Feather name="clock" size={17} color={colors.textMuted} style={styles.fieldIcon} />
              <View style={styles.fieldBody}>
                <Text style={styles.fieldValue}>{dayLabel}</Text>
                <View style={styles.timeRow}>
                  {renderPicker('start', selection.startMs, 'time', 'Start time')}
                  <Text style={styles.timeDash}>–</Text>
                  {renderPicker('end', selection.endMs, 'time', 'End time')}
                  <Text style={styles.duration}>{durationMinutes} min</Text>
                </View>
              </View>
            </View>

            <View style={styles.fieldRow}>
              <Feather name="calendar" size={17} color={colors.textMuted} style={styles.fieldIcon} />
              <View style={styles.fieldBody}>
                <Text style={styles.fieldLabel}>Accountability deadline</Text>
                <View style={styles.timeRow}>
                  {renderPicker('deadline', deadlineMs, 'datetime', 'Accountability deadline')}
                </View>
              </View>
            </View>

            <View style={styles.attachSection}>
              <Pressable
                style={styles.attachToggle}
                disabled={locked}
                onPress={() => setAttaching((value) => !value)}
                accessibilityRole="button"
                accessibilityState={{ expanded: attaching }}
              >
                <Feather name="link-2" size={16} color={colors.textMuted} />
                <Text style={styles.attachText}>Attach an existing task instead</Text>
                <Feather name={attaching ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
              </Pressable>
              {attaching ? (
                <View style={styles.attachBody}>
                  <View style={styles.searchRow}>
                    <Feather name="search" size={14} color={colors.textMuted} />
                    <TextInput
                      value={query}
                      onChangeText={setQuery}
                      placeholder="Search tasks…"
                      placeholderTextColor={colors.inputPlaceholder}
                      style={styles.searchInput}
                      accessibilityLabel="Search existing tasks"
                    />
                  </View>
                  {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
                  {!tasks && !loadError ? <ActivityIndicator style={styles.loading} color={colors.accentCyan} /> : null}
                  {tasks && eligible.length === 0 ? (
                    <Text style={styles.empty}>{query.trim() ? 'No matching tasks.' : 'No active tasks due after this block.'}</Text>
                  ) : null}
                  {eligible.slice(0, 50).map((task) => (
                    <Pressable
                      key={task.id}
                      style={styles.taskRow}
                      onPress={() => onPickExisting(task, selection)}
                      accessibilityRole="button"
                    >
                      <View style={[styles.dot, { backgroundColor: statusFillColor(task.status) }]} />
                      <View style={styles.taskText}>
                        <Text style={styles.taskTitle} numberOfLines={1}>{task.title || '(No title)'}</Text>
                        <Text style={styles.taskDue}>Due {formatDue(Date.parse(task.deadline))}</Text>
                      </View>
                    </Pressable>
                  ))}
                  {tooLate > 0 ? <Text style={styles.hiddenNote}>{tooLate} hidden — due before this block ends</Text> : null}
                </View>
              ) : null}
            </View>

            {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}

            <View style={styles.footer}>
              <Pressable style={styles.cancelButton} disabled={saving} onPress={onClose} accessibilityRole="button">
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.saveButton, (saving || !title.trim()) && styles.saveButtonDisabled]}
                disabled={saving || !title.trim()}
                onPress={() => { void save(); }}
                accessibilityRole="button"
              >
                {saving ? <ActivityIndicator size="small" color={colors.primaryFg} /> : null}
                <Text style={styles.saveText}>{saving ? 'Saving…' : savedTaskId ? 'Retry scheduling' : 'Save'}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>

      {androidPicker ? (
        <DateTimePicker
          value={new Date(androidPicker === 'start' ? selection.startMs : androidPicker === 'end' ? selection.endMs : deadlineMs)}
          mode={androidPicker === 'deadline' ? 'date' : 'time'}
          is24Hour
          onChange={handlePicker(androidPicker)}
        />
      ) : null}
    </Modal>
  );
}

const makeStyles = (colors: Colors, isDark: boolean) => StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: isDark ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.2)',
  },
  sheet: {
    maxHeight: 640,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  headerLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: colors.textMuted,
  },
  titleInput: {
    fontSize: 20,
    fontWeight: '600',
    color: colors.text,
    paddingVertical: 8,
    borderBottomWidth: 2,
    borderBottomColor: colors.borderStrong,
    marginBottom: 16,
  },
  subtasks: {
    gap: 4,
    marginBottom: 16,
  },
  subtaskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  subtaskInput: {
    flex: 1,
    fontSize: 14,
    color: colors.text,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  addSubtask: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
  },
  addSubtaskText: {
    fontSize: 13,
    color: colors.textMuted,
  },
  fieldRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  fieldIcon: {
    marginTop: 2,
  },
  fieldBody: {
    flex: 1,
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12,
    color: colors.textMuted,
  },
  fieldValue: {
    fontSize: 15,
    color: colors.text,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  timeDash: {
    color: colors.textMuted,
  },
  duration: {
    marginLeft: 4,
    fontSize: 12,
    color: colors.textMuted,
  },
  androidPickerButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  androidPickerText: {
    fontSize: 14,
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  attachSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  attachToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
  },
  attachText: {
    flex: 1,
    fontSize: 13,
    color: colors.textMuted,
  },
  attachBody: {
    paddingBottom: 8,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    height: 36,
    borderRadius: 10,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    marginBottom: 4,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.text,
  },
  loading: {
    marginVertical: 12,
  },
  empty: {
    paddingVertical: 12,
    textAlign: 'center',
    fontSize: 12,
    color: colors.textMuted,
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  taskText: {
    flex: 1,
    gap: 2,
  },
  taskTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  taskDue: {
    fontSize: 11,
    color: colors.textMuted,
  },
  hiddenNote: {
    paddingTop: 6,
    fontSize: 11,
    color: colors.textSubtle,
  },
  error: {
    marginTop: 12,
    fontSize: 13,
    color: colors.destructive,
  },
  footer: {
    marginTop: 16,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 12,
  },
  cancelButton: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
  },
  cancelText: {
    fontSize: 14,
    color: colors.textMuted,
  },
  saveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.accentCyan,
  },
  saveButtonDisabled: {
    opacity: 0.4,
  },
  saveText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.primaryFg,
  },
});
