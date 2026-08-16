import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Slot, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Animated, AppState, Easing, Pressable, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as SplashScreen from 'expo-splash-screen';
import * as Linking from 'expo-linking';
import * as AlarmKit from 'alarm-kit';
import { Feather } from '@expo/vector-icons';
import Toast, { type ToastConfig, type ToastConfigParams } from 'react-native-toast-message';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { radius, spacing, typography } from '@/lib/theme';
import { ThemeProvider, useTheme } from '@/lib/ThemeContext';
import {
  clearLocalReminderNotificationsAsync,
  getTaskIdFromNotificationResponse,
  getUrlFromNotificationResponse,
  registerRemoteReminderDeliveryTaskAsync,
  registerForPushNotificationsAsync,
  syncLocalReminderNotificationsAsync,
} from '@/lib/notifications';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PomodoroProvider } from '@/components/pomodoro/PomodoroProvider';
import { AppQueryProvider } from '@/lib/query/client';
import { createRealtimeRateLimiter } from '@/lib/query/realtimeRateLimiter';
import { supabase } from '@/lib/supabase';

void SplashScreen.preventAutoHideAsync().catch(() => {});

interface ThemedToastProps extends ToastConfigParams<any> {
  tone: 'success' | 'error' | 'info';
  isDark: boolean;
}

function ThemedToast({
  isVisible,
  text1,
  onPress,
  tone,
  isDark,
}: ThemedToastProps) {
  const progress = useRef(new Animated.Value(0)).current;
  const iconColor = tone === 'success' ? '#86EFAC' : tone === 'error' ? '#FCA5A5' : '#93C5FD';
  const iconName = tone === 'success' ? 'check' : tone === 'error' ? 'x' : 'info';
  const iconBg = tone === 'success'
    ? 'rgba(34,197,94,0.18)'
    : tone === 'error' ? 'rgba(248,113,113,0.18)' : 'rgba(59,130,246,0.2)';
  const backgroundColor = isDark ? '#172033' : '#111827';
  const bodyColor = '#F8FAFC';

  useEffect(() => {
    if (isVisible) {
      Animated.spring(progress, {
        toValue: 1,
        useNativeDriver: true,
        tension: 120,
        friction: 14,
      }).start();
      return;
    }

    Animated.timing(progress, {
      toValue: 0,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [isVisible, progress]);

  return (
    <Animated.View
      style={[
        {
          maxWidth: '88%',
          minHeight: 50,
          borderRadius: radius.full,
          backgroundColor,
          alignSelf: 'center',
          shadowColor: isDark ? '#020617' : '#0F172A',
          shadowOffset: { width: 0, height: 10 },
          shadowOpacity: isDark ? 0.48 : 0.28,
          shadowRadius: 18,
          elevation: 14,
        },
        {
          opacity: progress,
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [20, 0],
              }),
            },
            {
              scale: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.96, 1],
              }),
            },
          ],
        },
      ]}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={() => {
          if (onPress) {
            onPress();
            return;
          }
          Toast.hide();
        }}
        accessibilityRole="button"
        accessibilityLabel={text1 ? `Dismiss notification: ${text1}` : 'Dismiss notification'}
        style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 6, paddingRight: spacing.md, paddingVertical: 6, gap: spacing.sm }}
      >
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: radius.full,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: iconBg,
          }}
        >
          <Feather name={iconName} size={18} color={iconColor} />
        </View>
        <Text
          style={{
            color: bodyColor,
            fontSize: typography.base,
            fontWeight: typography.semibold,
            lineHeight: 20,
            flexShrink: 1,
          }}
          numberOfLines={3}
        >
          {text1}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

function makeToastConfig(isDark: boolean): ToastConfig {
  return {
    error: (props) => <ThemedToast {...props} tone="error" isDark={isDark} />,
    info: (props) => <ThemedToast {...props} tone="info" isDark={isDark} />,
    proofError: (props) => <ThemedToast {...props} tone="error" isDark={isDark} />,
    proofSuccess: (props) => <ThemedToast {...props} tone="success" isDark={isDark} />,
    success: (props) => <ThemedToast {...props} tone="success" isDark={isDark} />,
  };
}

function AuthGuard() {
  const { session, authInitialized, loading } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const notificationListener = useRef<Notifications.Subscription | null>(null);
  const responseListener = useRef<Notifications.Subscription | null>(null);
  const lastHandledNotificationId = useRef<string | null>(null);
  const lastHandledAlarmKitActionId = useRef<string | null>(null);
  const [routeReady, setRouteReady] = useState(false);
  const [splashHidden, setSplashHidden] = useState(false);

  const routeFromNotificationResponse = useCallback((
    response: Notifications.NotificationResponse | null | undefined,
  ) => {
    const notificationId = response?.notification.request.identifier ?? null;
    if (!notificationId || lastHandledNotificationId.current === notificationId) {
      return;
    }

    const targetUrl = getUrlFromNotificationResponse(response);
    if (targetUrl === '/tasks') {
      lastHandledNotificationId.current = notificationId;
      router.push('/(app)/tasks');
      return;
    }

    const taskId = getTaskIdFromNotificationResponse(response);
    if (!taskId) return;

    lastHandledNotificationId.current = notificationId;
    router.push(`/(app)/tasks/${taskId}`);
  }, [router]);

  const routeFromAlarmKitOpenTask = useCallback((
    payload: AlarmKit.OpenTaskAlarmAction | null | undefined,
  ) => {
    const isAggregate = payload?.aggregate === true;
    const taskId = typeof payload?.taskId === 'string' ? payload.taskId.trim() : '';
    if (!isAggregate && !taskId) return;

    const actionId =
      (typeof payload?.nativeAlarmId === 'string' && payload.nativeAlarmId.trim())
      || (typeof payload?.reminderId === 'string' && payload.reminderId.trim())
      || taskId
      || 'aggregate';

    if (lastHandledAlarmKitActionId.current === actionId) {
      return;
    }

    lastHandledAlarmKitActionId.current = actionId;
    if (isAggregate) {
      router.push('/(app)/tasks');
      return;
    }

    router.push(`/(app)/tasks/${taskId}`);
  }, [router]);

  const routeFromAlarmKitURL = useCallback((url: string | null | undefined) => {
    if (typeof url !== 'string' || !url.startsWith('vouch:')) return;

    const parsed = Linking.parse(url);
    // Accept both the legacy `vouch:/tasks` shape and the canonical
    // `vouch://tasks` shape used by the AlarmKit App Intent.
    const hostname = typeof parsed.hostname === 'string' ? parsed.hostname : '';
    const pathname = typeof parsed.path === 'string' ? parsed.path : '';
    const path = [hostname, pathname]
      .filter(Boolean)
      .join('/')
      .replace(/^\/+|\/+$/g, '');
    if (path === 'tasks') {
      const alarmId = typeof parsed.queryParams?.alarmId === 'string'
        ? parsed.queryParams.alarmId
        : '';
      const reminderId = typeof parsed.queryParams?.alarmReminderId === 'string'
        ? parsed.queryParams.alarmReminderId
        : '';
      routeFromAlarmKitOpenTask({
        taskId: '',
        reminderId,
        nativeAlarmId: alarmId,
        aggregate: true,
      });
      return;
    }

    const match = path.match(/^tasks\/([^/?#]+)/);
    if (!match?.[1]) return;

    const alarmId = typeof parsed.queryParams?.alarmId === 'string'
      ? parsed.queryParams.alarmId
      : null;
    const reminderId = typeof parsed.queryParams?.alarmReminderId === 'string'
      ? parsed.queryParams.alarmReminderId
      : null;

    routeFromAlarmKitOpenTask({
      taskId: decodeURIComponent(match[1]),
      reminderId: reminderId ?? '',
      nativeAlarmId: alarmId ?? '',
    });
  }, [routeFromAlarmKitOpenTask]);

  useEffect(() => {
    let cancelled = false;

    async function resolveInitialRoute() {
      if (!authInitialized) return;

      const topSegment = (segments[0] ?? '') as string;
      const inAppGroup = topSegment === '(app)';
      const inAuthGroup = topSegment === '(auth)';
      const isPublicUtilityRoute = topSegment === 'email-confirmed';

      if (session) {
        if (!inAppGroup) {
          router.replace('/(app)/tasks');
          return;
        }
        if (!cancelled) setRouteReady(true);
        return;
      }

      if (inAuthGroup || isPublicUtilityRoute) {
        if (!cancelled) setRouteReady(true);
        return;
      }

      const seen = await AsyncStorage.getItem('vouch_onboarding_seen');
      if (cancelled) return;
      router.replace(seen ? '/(auth)/sign-in' : '/(auth)/onboarding');
    }

    void resolveInitialRoute();

    return () => {
      cancelled = true;
    };
  }, [authInitialized, session, segments, router]);

  useEffect(() => {
    if (!routeReady || splashHidden) return;
    if (session && loading) return;

    SplashScreen.hideAsync()
      .catch(() => {})
      .finally(() => {
        setSplashHidden(true);
      });
  }, [routeReady, splashHidden, session, loading]);

  // Register for push notifications once the user is authenticated.
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId) {
      void clearLocalReminderNotificationsAsync();
      return;
    }

    let disposed = false;
    let syncInFlight = false;
    let syncQueued = false;
    const notificationAbortController = new AbortController();

    const runReminderSync = async () => {
      if (disposed) return;
      if (syncInFlight) {
        syncQueued = true;
        return;
      }

      syncInFlight = true;
      try {
        do {
          syncQueued = false;
          await syncLocalReminderNotificationsAsync(userId);
        } while (!disposed && syncQueued);
      } finally {
        syncInFlight = false;
      }
    };

    const reminderSyncLimiter = createRealtimeRateLimiter({
      label: `local-reminders:${userId}`,
      callback: () => {
        void runReminderSync();
      },
      maxRunsPerWindow: 6,
      minIntervalMs: 3000,
    });

    const tasksChannel = supabase
      .channel(`local-reminder-sync:tasks:${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks', filter: `user_id=eq.${userId}` },
        (payload: any) => {
          const { eventType, new: newRow, old: oldRow } = payload;

          if (eventType === 'INSERT' || eventType === 'DELETE') {
            reminderSyncLimiter.trigger();
            return;
          }

          const statusChanged = newRow?.status !== oldRow?.status;
          const deadlineChanged = newRow?.deadline !== oldRow?.deadline;
          const postponedChanged = newRow?.postponed_at !== oldRow?.postponed_at;

          if (statusChanged || deadlineChanged || postponedChanged) {
            reminderSyncLimiter.trigger();
          }
        },
      )
      .subscribe((status, reason) => {
        if (status === 'CHANNEL_ERROR') {
          console.warn('[layout] tasks channel subscribe error:', reason instanceof Error ? reason.message : String(reason ?? 'unknown'));
        }
      });

    const remindersChannel = supabase
      .channel(`local-reminder-sync:task-reminders:${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'task_reminders', filter: `user_id=eq.${userId}` },
        (payload: any) => {
          const { eventType, new: newRow, old: oldRow } = payload;

          if (eventType === 'INSERT' || eventType === 'DELETE') {
            reminderSyncLimiter.trigger();
            return;
          }

          const onlyNotifiedAtChanged =
            newRow?.notified_at !== oldRow?.notified_at &&
            newRow?.reminder_at === oldRow?.reminder_at &&
            newRow?.source === oldRow?.source &&
            newRow?.alarm_enabled === oldRow?.alarm_enabled;

          if (!onlyNotifiedAtChanged) {
            reminderSyncLimiter.trigger();
          }
        },
      )
      .subscribe((status, reason) => {
        if (status === 'CHANNEL_ERROR') {
          console.warn('[layout] task-reminders channel subscribe error:', reason instanceof Error ? reason.message : String(reason ?? 'unknown'));
        }
      });

    const profileChannel = supabase
      .channel(`local-reminder-sync:profile:${userId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
        (payload: any) => {
          const { new: newRow, old: oldRow } = payload;

          if (
            newRow?.notification_sound_key !== oldRow?.notification_sound_key
            || newRow?.deadline_due_warning_enabled !== oldRow?.deadline_due_warning_enabled
          ) {
            reminderSyncLimiter.trigger();
          }
        },
      )
      .subscribe((status, reason) => {
        if (status === 'CHANNEL_ERROR') {
          console.warn('[layout] profile channel subscribe error:', reason instanceof Error ? reason.message : String(reason ?? 'unknown'));
        }
      });

    const appStateSubscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        void runReminderSync();
      }
    });

    void registerForPushNotificationsAsync(userId, notificationAbortController.signal);
    void registerRemoteReminderDeliveryTaskAsync();
    void runReminderSync();
    void Notifications.getLastNotificationResponseAsync().then(routeFromNotificationResponse);
    void AlarmKit.consumePendingOpenTaskActionsAsync()
      .then((actions) => {
        actions.forEach(routeFromAlarmKitOpenTask);
      })
      .catch((err) => {
        console.warn('[layout] failed to consume pending AlarmKit actions:', err);
      });
    void Linking.getInitialURL()
      .then(routeFromAlarmKitURL)
      .catch((err) => {
        console.warn('[layout] failed to read initial URL:', err);
      });

    // Notification received while app is open — no special action needed since
    // the app already reflects live state.
    notificationListener.current = Notifications.addNotificationReceivedListener(
      (_notification) => {},
    );

    // User taps a notification — route to the relevant task if a task_id is
    // embedded in the notification data payload.
    responseListener.current = Notifications.addNotificationResponseReceivedListener(
      routeFromNotificationResponse,
    );
    const alarmKitOpenTaskSubscription = AlarmKit.addOpenTaskListener(routeFromAlarmKitOpenTask);
    const alarmKitURLSubscription = Linking.addEventListener('url', ({ url }) => {
      routeFromAlarmKitURL(url);
    });

    return () => {
      disposed = true;
      notificationAbortController.abort();
      reminderSyncLimiter.dispose();
      appStateSubscription.remove();
      void supabase.removeChannel(tasksChannel);
      void supabase.removeChannel(remindersChannel);
      void supabase.removeChannel(profileChannel);
      notificationListener.current?.remove();
      responseListener.current?.remove();
      alarmKitOpenTaskSubscription.remove();
      alarmKitURLSubscription.remove();
    };
  }, [routeFromAlarmKitOpenTask, routeFromAlarmKitURL, routeFromNotificationResponse, session?.user?.id]);

  // Always keep <Slot /> mounted so child navigators ((app), (auth)) are never
  // torn down mid-navigation. The native splash screen covers the initial load.
  return <Slot />;
}

function ThemedRoot() {
  const { colors, isDark } = useTheme();
  const toastConfig = useMemo(() => makeToastConfig(isDark), [isDark]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <AuthGuard />
      <Toast config={toastConfig} bottomOffset={28} visibilityTime={2800} />
    </View>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.gestureRoot}>
      <SafeAreaProvider>
        <AppQueryProvider>
          <ThemeProvider>
            <ErrorBoundary>
              <AuthProvider>
                <PomodoroProvider>
                  <ThemedRoot />
                </PomodoroProvider>
              </AuthProvider>
            </ErrorBoundary>
          </ThemeProvider>
        </AppQueryProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  gestureRoot: {
    flex: 1,
  },
});
