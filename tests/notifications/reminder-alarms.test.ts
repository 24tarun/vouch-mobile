import { Alert, Linking } from 'react-native';
import * as AlarmKit from 'alarm-kit';
import { ensureReminderAlarmAuthorizationAsync } from '@/lib/reminder-alarms';

jest.mock('alarm-kit', () => ({
  getAlarmAuthorizationStatusAsync: jest.fn(),
  requestAlarmAuthorizationAsync: jest.fn(),
}));

const mockGetStatus = AlarmKit.getAlarmAuthorizationStatusAsync as jest.Mock;
const mockRequestAuthorization = AlarmKit.requestAlarmAuthorizationAsync as jest.Mock;

describe('reminder alarm authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('requests undecided permission and enables only when authorized', async () => {
    mockGetStatus.mockResolvedValue('not_determined');
    mockRequestAuthorization.mockResolvedValue('authorized');

    await expect(ensureReminderAlarmAuthorizationAsync()).resolves.toBe(true);
    expect(mockRequestAuthorization).toHaveBeenCalledTimes(1);
  });

  it('leaves the alarm off and offers Settings when permission is denied', async () => {
    mockGetStatus.mockResolvedValue('denied');
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const settingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);

    await expect(ensureReminderAlarmAuthorizationAsync()).resolves.toBe(false);
    expect(alertSpy).toHaveBeenCalledWith(
      'Allow alarms for Vouch',
      expect.any(String),
      expect.any(Array),
    );

    const buttons = alertSpy.mock.calls[0][2] ?? [];
    buttons[1]?.onPress?.();
    expect(settingsSpy).toHaveBeenCalledTimes(1);
  });
});
