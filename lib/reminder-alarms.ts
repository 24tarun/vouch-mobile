import { useEffect, useState } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import * as AlarmKit from 'alarm-kit';

export function useReminderAlarmAvailability(): boolean {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    if (Platform.OS !== 'ios') return () => { active = false; };

    void AlarmKit.isAlarmKitAvailableAsync()
      .then((nextAvailable) => {
        if (active) setAvailable(nextAvailable);
      })
      .catch(() => {
        if (active) setAvailable(false);
      });

    return () => { active = false; };
  }, []);

  return available;
}

export async function ensureReminderAlarmAuthorizationAsync(): Promise<boolean> {
  let status: AlarmKit.AlarmKitAuthorizationStatus = 'unavailable';
  try {
    status = await AlarmKit.getAlarmAuthorizationStatusAsync();
    if (status === 'not_determined') {
      status = await AlarmKit.requestAlarmAuthorizationAsync();
    }
  } catch {
    status = 'unavailable';
  }

  if (status === 'authorized') return true;

  Alert.alert(
    'Allow alarms for Vouch',
    'Alarm permission is required for alarm-style reminders. This reminder will stay as a normal notification.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open Settings', onPress: () => { void Linking.openSettings(); } },
    ],
  );
  return false;
}
