import { fireEvent, render } from '@testing-library/react-native';

import { TaskDetailSubtasks } from '@/components/tasks/TaskDetailSubtasks';

jest.mock('@expo/vector-icons', () => {
  const { Text } = jest.requireActual('react-native');
  return { Feather: ({ name }: { name: string }) => <Text>{name}</Text> };
});

jest.mock('@/lib/ThemeContext', () => {
  const { darkColors } = jest.requireActual('@/lib/theme');
  return { useTheme: () => ({ colors: darkColors, isDark: true }) };
});

const completedSubtask = {
  id: 'subtask-1',
  title: 'Retained step',
  is_completed: true,
  completed_at: '2026-09-12T10:00:00.000Z',
};

const noop = () => {};

function renderSubtasks(editable: boolean, subtasks = [completedSubtask]) {
  const onAdd = jest.fn();
  const onToggle = jest.fn();
  const onDelete = jest.fn();
  const view = render(
    <TaskDetailSubtasks
      subtasks={subtasks}
      editable={editable}
      draft=""
      inputRef={{ current: null }}
      onDraftChange={noop}
      onAdd={onAdd}
      onToggle={onToggle}
      onDelete={onDelete}
      maxSubtasks={20}
    />,
  );

  return { view, onAdd, onToggle, onDelete };
}

describe('TaskDetailSubtasks', () => {
  it('keeps active task subtasks editable', () => {
    const { view, onToggle, onDelete } = renderSubtasks(true);

    fireEvent.press(view.getByLabelText('Mark subtask incomplete'));
    fireEvent.press(view.getByLabelText('Delete subtask'));

    expect(onToggle).toHaveBeenCalledWith(completedSubtask);
    expect(onDelete).toHaveBeenCalledWith(completedSubtask.id);
    expect(view.getByPlaceholderText('Add subtask...')).toBeTruthy();
  });

  it('renders historical subtasks as a read-only checklist', () => {
    const { view } = renderSubtasks(false);

    expect(view.getByText('Retained step')).toBeTruthy();
    expect(view.getByLabelText('Completed subtask')).toBeTruthy();
    expect(view.queryByLabelText('Delete subtask')).toBeNull();
    expect(view.queryByPlaceholderText('Add subtask...')).toBeNull();
  });

  it('hides an empty historical subtask section', () => {
    const { view } = renderSubtasks(false, []);

    expect(view.queryByTestId('task-detail-subtasks')).toBeNull();
  });
});
