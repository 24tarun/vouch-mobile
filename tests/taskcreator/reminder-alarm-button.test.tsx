/* eslint-disable @typescript-eslint/no-require-imports */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ReminderAlarmButton } from '@/components/tasks/ReminderAlarmButton';

jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) => React.createElement(Text, null, name),
  };
});

describe('ReminderAlarmButton', () => {
  it('renders the outline state and exposes a full accessible toggle action', () => {
    const onPress = jest.fn();
    const { getByLabelText, getByText } = render(
      <ReminderAlarmButton enabled={false} onPress={onPress} />,
    );

    const button = getByLabelText('Enable alarm for reminder');
    expect(getByText('alarm-outline')).toBeTruthy();
    expect(button.props.accessibilityState).toEqual({ selected: false, disabled: false });
    fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('renders a solid selected alarm icon', () => {
    const { getByLabelText, getByText } = render(
      <ReminderAlarmButton enabled onPress={jest.fn()} />,
    );

    const button = getByLabelText('Disable alarm for reminder');
    expect(getByText('alarm')).toBeTruthy();
    expect(button.props.accessibilityState).toEqual({ selected: true, disabled: false });
  });
});
