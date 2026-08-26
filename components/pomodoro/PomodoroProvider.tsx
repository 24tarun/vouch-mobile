import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState } from 'react-native';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import type { PomoSession } from '@/lib/types';
import { createRealtimeRateLimiter } from '@/lib/query/realtimeRateLimiter';
import { MAX_POMO_DURATION_MINUTES } from '@/lib/constants/timings';
import { resolveUserClientInstanceId } from '@/lib/user-client-instance';
import { describePomoConflict, type PomoConflictSummary } from '@/lib/pomodoro-owner';
import { armOwnedPomoExitRequest, disarmOwnedPomoExitRequest } from '@/lib/pomo-native-lifecycle';
import { PomodoroTimer } from './PomodoroTimer';

type PomoEndSource = 'manual_stop' | 'timer_completed' | 'system';
type PomoSessionWithTask = PomoSession & PomoConflictSummary;
type PomodoroContextType = {
  session: PomoSession | null;
  taskTitle: string | null;
  isLoading: boolean;
  minimized: boolean;
  setMinimized: (value: boolean) => void;
  startSession: (taskId: string, durationMinutes: number) => Promise<void>;
  pauseSession: () => Promise<void>;
  resumeSession: () => Promise<void>;
  stopSession: (source?: PomoEndSource) => Promise<void>;
};

const PomodoroContext = createContext<PomodoroContextType | undefined>(undefined);

async function heartbeatOwnedSession(sessionId: string): Promise<void> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  const ownerUserClientInstanceId = await resolveUserClientInstanceId(user.id);
  if (!ownerUserClientInstanceId) return;

  await (supabase.from('pomo_sessions') as any)
    .update({ owner_heartbeat_at: new Date().toISOString(), close_requested_at: null })
    .eq('id', sessionId)
    .eq('user_id', user.id)
    .eq('owner_user_client_instance_id', ownerUserClientInstanceId)
    .in('status', ['ACTIVE', 'PAUSED']);
}

function normalizePomoMinutes(durationMinutes: number) {
  return Number.isFinite(durationMinutes) ? Math.trunc(durationMinutes) : NaN;
}

function isValidPomoDurationMinutes(durationMinutes: number) {
  return Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= MAX_POMO_DURATION_MINUTES;
}

export function usePomodoro() {
  const context = useContext(PomodoroContext);
  if (!context) {
    throw new Error('usePomodoro must be used within a PomodoroProvider');
  }
  return context;
}

export function PomodoroProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<PomoSession | null>(null);
  const [taskTitle, setTaskTitle] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [minimized, setMinimized] = useState(false);
  const [blockingSession, setBlockingSession] = useState<PomoSessionWithTask | null>(null);
  const pomoChannelRef = useRef<RealtimeChannel | null>(null);
  const pomoRefreshLimiterRef = useRef<ReturnType<typeof createRealtimeRateLimiter> | null>(null);
  const locallyStartedSessionIdRef = useRef<string | null>(null);
  const lastSeenSessionIdRef = useRef<string | null>(null);
  const lastShownBlockingSessionIdRef = useRef<string | null>(null);

  const clearPomoChannel = useCallback(() => {
    const channel = pomoChannelRef.current;
    pomoRefreshLimiterRef.current?.dispose();
    pomoRefreshLimiterRef.current = null;
    if (!channel) return;
    void supabase.removeChannel(channel);
    pomoChannelRef.current = null;
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const {
        data: { session: authSession },
      } = await supabase.auth.getSession();

      if (!authSession?.user?.id) {
        setSession(null);
        setBlockingSession(null);
        setTaskTitle(null);
        return;
      }

      const ownerUserClientInstanceId = await resolveUserClientInstanceId(authSession.user.id);
      if (!ownerUserClientInstanceId) {
        setSession(null);
        setBlockingSession(null);
        return;
      }

      const { data } = await (supabase
        .from('pomo_sessions') as any)
        .select(`
          *,
          task:tasks(id, title),
          owner:user_client_instances!pomo_sessions_owner_user_client_instance_id_fkey(
            id, platform, client_name, device_label
          )
        `)
        .eq('user_id', authSession.user.id)
        .in('status', ['ACTIVE', 'PAUSED'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const activeSession = (data as PomoSessionWithTask | null) ?? null;
      const sessionData = activeSession?.owner_user_client_instance_id === ownerUserClientInstanceId
        ? activeSession
        : null;
      const nextBlockingSession = activeSession && !sessionData ? activeSession : null;
      setBlockingSession(nextBlockingSession);
      if (nextBlockingSession) {
        if (lastShownBlockingSessionIdRef.current !== nextBlockingSession.id) {
          Alert.alert('Pomodoro already underway', describePomoConflict(nextBlockingSession));
          lastShownBlockingSessionIdRef.current = nextBlockingSession.id;
        }
      } else {
        lastShownBlockingSessionIdRef.current = null;
      }
      const nextSessionId = sessionData?.id ?? null;
      const previousSessionId = lastSeenSessionIdRef.current;

      if (sessionData) {
        setSession(sessionData);
        setTaskTitle(sessionData.task?.title?.trim() || 'Focus');

        if (previousSessionId !== nextSessionId) {
          const startedLocally = locallyStartedSessionIdRef.current === nextSessionId;
          setMinimized(!startedLocally);
        }

        // The Supabase session (and its refresh token) is re-fetched every time
        // this function runs, which rotates the refresh token well before the
        // native exit-request blob would naturally get re-armed. Re-arm here,
        // on the same cadence, so the tokens the native side holds at kill
        // time are never more than one refresh cycle stale. See
        // code-review/02-correctness-findings.md #3.
        try {
          await armOwnedPomoExitRequest(sessionData.id);
        } catch (armError) {
          console.warn('Failed to re-arm pomo exit request after session refresh', armError);
        }
      } else {
        setSession(null);
        setTaskTitle(null);
        locallyStartedSessionIdRef.current = null;
      }

      lastSeenSessionIdRef.current = nextSessionId;
    } catch (error) {
      console.error('Failed to fetch active pomodoro session', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    const subscribeToPomoSessions = (userId: string) => {
      clearPomoChannel();
      pomoRefreshLimiterRef.current = createRealtimeRateLimiter({
        label: `pomo-sessions:${userId}`,
        callback: () => {
          void refreshSession();
        },
      });
      const channel = supabase
        .channel(`realtime:pomo_sessions:${userId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'pomo_sessions',
            filter: `user_id=eq.${userId}`,
          },
          () => {
            pomoRefreshLimiterRef.current?.trigger();
          },
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            void refreshSession();
          }
        });

      pomoChannelRef.current = channel;
    };

    const initialize = async () => {
      await refreshSession();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!mounted) return;
      if (user?.id) {
        subscribeToPomoSessions(user.id);
      }
    };

    void initialize();

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, authSession) => {
      if (authSession?.user?.id) {
        subscribeToPomoSessions(authSession.user.id);
        void refreshSession();
      } else {
        clearPomoChannel();
        setSession(null);
        setBlockingSession(null);
        setTaskTitle(null);
        locallyStartedSessionIdRef.current = null;
        lastSeenSessionIdRef.current = null;
        lastShownBlockingSessionIdRef.current = null;
      }
    });

    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
      clearPomoChannel();
    };
  }, [clearPomoChannel, refreshSession]);

  useEffect(() => {
    if (!session) return;
    const interval = setInterval(() => {
      void refreshSession();
    }, 15000);
    return () => clearInterval(interval);
  }, [refreshSession, session]);

  const activeSessionId = session?.id ?? null;

  useEffect(() => {
    if (activeSessionId) {
      void armOwnedPomoExitRequest(activeSessionId);
    } else if (!isLoading) {
      void disarmOwnedPomoExitRequest();
    }
  }, [activeSessionId, isLoading]);

  useEffect(() => {
    if (!activeSessionId) return;

    let currentAppState = AppState.currentState;
    const heartbeat = () => {
      if (currentAppState !== 'active') return;
      void heartbeatOwnedSession(activeSessionId);
    };
    heartbeat();
    const heartbeatInterval = setInterval(heartbeat, 10_000);
    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      currentAppState = nextState;
      if (nextState === 'active') {
        heartbeat();
        void armOwnedPomoExitRequest(activeSessionId);
        void refreshSession();
      }
    });

    return () => {
      clearInterval(heartbeatInterval);
      appStateSubscription.remove();
    };
  }, [activeSessionId, refreshSession]);

  const startSession = useCallback(async (taskId: string, durationMinutes: number) => {
    const normalizedDuration = normalizePomoMinutes(durationMinutes);
    if (!isValidPomoDurationMinutes(normalizedDuration)) {
      Alert.alert('Invalid pomodoro', `Pomodoro duration must be between 1 and ${MAX_POMO_DURATION_MINUTES} minutes.`);
      return;
    }

    if (session && (session.status === 'ACTIVE' || session.status === 'PAUSED')) {
      if (session.task_id !== taskId) {
        Alert.alert('Pomodoro already running for a different task', 'Please end the other Pomodoro to start a new one.');
      } else {
        setMinimized(false);
      }
      return;
    }

    if (blockingSession) {
      Alert.alert('Pomodoro already underway', describePomoConflict(blockingSession));
      return;
    }

    setIsLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        Alert.alert('Not signed in', 'You need to sign in before starting a pomodoro.');
        return;
      }

      const ownerUserClientInstanceId = await resolveUserClientInstanceId(user.id);
      if (!ownerUserClientInstanceId) {
        Alert.alert('Could not identify this device', 'Restart Vouch and try again.');
        return;
      }

      const { data: ownedTask } = await (supabase
        .from('tasks') as any)
        .select('id')
        .eq('id', taskId)
        .eq('user_id', user.id)
        .single();

      if (!ownedTask) {
        Alert.alert('Cannot start pomodoro', 'You do not have permission to start a pomodoro for this task.');
        return;
      }

      const { data: existing } = await (supabase
        .from('pomo_sessions') as any)
        .select(`
          *,
          task:tasks(id, title),
          owner:user_client_instances!pomo_sessions_owner_user_client_instance_id_fkey(
            id, platform, client_name, device_label
          )
        `)
        .eq('user_id', user.id)
        .in('status', ['ACTIVE', 'PAUSED'])
        .maybeSingle();

      if (existing) {
        Alert.alert('Pomodoro already underway', describePomoConflict(existing as PomoConflictSummary));
        await refreshSession();
        return;
      }

      const nowIso = new Date().toISOString();
      const { data: newSession, error } = await (supabase
        .from('pomo_sessions') as any)
        .insert({
          user_id: user.id,
          task_id: taskId,
          duration_minutes: normalizedDuration,
          is_strict: false,
          status: 'ACTIVE',
          started_at: nowIso,
          elapsed_seconds: 0,
          owner_heartbeat_at: nowIso,
          close_requested_at: null,
          owner_user_client_instance_id: ownerUserClientInstanceId,
        })
        .select('id')
        .single();

      if (error) {
        Alert.alert('Could not start pomodoro', error.message);
        return;
      }

      locallyStartedSessionIdRef.current = typeof newSession?.id === 'string' ? newSession.id : null;
      await refreshSession();
      setMinimized(false);
    } finally {
      setIsLoading(false);
    }
  }, [blockingSession, refreshSession, session]);

  const pauseSession = useCallback(async () => {
    if (!session) return;

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const ownerUserClientInstanceId = await resolveUserClientInstanceId(user.id);
    if (!ownerUserClientInstanceId) return;

    const { data: currentSession, error: sessionError } = await (supabase
      .from('pomo_sessions') as any)
      .select('*')
      .eq('id', session.id)
      .eq('user_id', user.id)
      .eq('owner_user_client_instance_id', ownerUserClientInstanceId)
      .single();

    if (sessionError || !currentSession) {
      Alert.alert('Could not pause pomodoro', sessionError?.message ?? 'Session not found.');
      return;
    }

    if (currentSession.status !== 'ACTIVE') {
      return;
    }

    const now = new Date();
    const startTime = new Date(currentSession.started_at);
    const additionalElapsed = Math.max(0, Math.floor((now.getTime() - startTime.getTime()) / 1000));
    const nextElapsed = Number(currentSession.elapsed_seconds ?? 0) + additionalElapsed;

    const { error } = await (supabase
      .from('pomo_sessions') as any)
      .update({
        status: 'PAUSED',
        elapsed_seconds: nextElapsed,
        paused_at: now.toISOString(),
        owner_heartbeat_at: now.toISOString(),
        close_requested_at: null,
      })
      .eq('id', session.id)
      .eq('user_id', user.id)
      .eq('owner_user_client_instance_id', ownerUserClientInstanceId)
      .eq('status', 'ACTIVE');

    if (error) {
      Alert.alert('Could not pause pomodoro', error.message);
      return;
    }

    await refreshSession();
  }, [refreshSession, session]);

  const resumeSession = useCallback(async () => {
    if (!session) return;

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const ownerUserClientInstanceId = await resolveUserClientInstanceId(user.id);
    if (!ownerUserClientInstanceId) return;

    const { error } = await (supabase
      .from('pomo_sessions') as any)
      .update({
        status: 'ACTIVE',
        started_at: new Date().toISOString(),
        paused_at: null,
        owner_heartbeat_at: new Date().toISOString(),
        close_requested_at: null,
      })
      .eq('id', session.id)
      .eq('user_id', user.id)
      .eq('owner_user_client_instance_id', ownerUserClientInstanceId)
      .eq('status', 'PAUSED');

    if (error) {
      Alert.alert('Could not resume pomodoro', error.message);
      return;
    }

    await refreshSession();
  }, [refreshSession, session]);

  const stopSession = useCallback(async (source: PomoEndSource = 'manual_stop') => {
    if (!session) return;

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const ownerUserClientInstanceId = await resolveUserClientInstanceId(user.id);
    if (!ownerUserClientInstanceId) return;

    const { data: currentSession, error: sessionError } = await (supabase
      .from('pomo_sessions') as any)
      .select('*')
      .eq('id', session.id)
      .eq('user_id', user.id)
      .eq('owner_user_client_instance_id', ownerUserClientInstanceId)
      .single();

    if (sessionError || !currentSession) {
      Alert.alert('Could not stop pomodoro', sessionError?.message ?? 'Session not found.');
      return;
    }

    if (currentSession.status === 'COMPLETED' || currentSession.status === 'DELETED') {
      await refreshSession();
      return;
    }

    let finalElapsed = Number(currentSession.elapsed_seconds ?? 0);
    if (currentSession.status === 'ACTIVE') {
      const now = new Date();
      const startTime = new Date(currentSession.started_at);
      finalElapsed += Math.max(0, Math.floor((now.getTime() - startTime.getTime()) / 1000));
    }
    finalElapsed = Math.min(Number(currentSession.duration_minutes) * 60, finalElapsed);

    const completedAt = new Date().toISOString();
    const { error } = await (supabase
      .from('pomo_sessions') as any)
      .update({
        status: 'COMPLETED',
        elapsed_seconds: finalElapsed,
        completed_at: completedAt,
        close_requested_at: null,
      })
      .eq('id', session.id)
      .eq('user_id', user.id)
      .eq('owner_user_client_instance_id', ownerUserClientInstanceId);

    if (error) {
      Alert.alert('Could not stop pomodoro', error.message);
      return;
    }

    if (currentSession.task_id) {
      const { data: task } = await (supabase
        .from('tasks') as any)
        .select('id, title, status')
        .eq('id', currentSession.task_id)
        .eq('user_id', user.id)
        .single();

      if (task?.status) {
        const { error: eventError } = await (supabase.from('task_events') as any).insert({
          task_id: currentSession.task_id,
          event_type: 'POMO_COMPLETED',
          actor_id: user.id,
          actor_user_client_instance_id: ownerUserClientInstanceId,
          from_status: task.status,
          to_status: task.status,
          metadata: {
            session_id: currentSession.id,
            duration_minutes: currentSession.duration_minutes,
            elapsed_seconds: finalElapsed,
            source,
          },
        });

        if (eventError && eventError.code !== '23505') {
          console.error('Failed to log POMO_COMPLETED event:', eventError);
        }
      }
    }

    await refreshSession();
  }, [refreshSession, session]);

  const contextValue = useMemo(() => ({
    session,
    taskTitle,
    isLoading,
    minimized,
    setMinimized,
    startSession,
    pauseSession,
    resumeSession,
    stopSession,
  }), [session, taskTitle, isLoading, minimized, startSession, pauseSession, resumeSession, stopSession]);

  return (
    <PomodoroContext.Provider value={contextValue}>
      {children}
      {session && !minimized ? (
        <PomodoroTimer
          session={session}
          taskTitle={taskTitle || 'Focus'}
          onMinimize={() => setMinimized(true)}
          onPause={() => { void pauseSession(); }}
          onResume={() => { void resumeSession(); }}
          onStop={(source) => { void stopSession(source); }}
        />
      ) : null}
    </PomodoroContext.Provider>
  );
}
