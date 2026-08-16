import { armPomoExitRequestAsync, disarmPomoExitRequestAsync } from 'pomo-lifecycle';
import { supabase } from '@/lib/supabase';
import { resolveUserClientInstanceId } from '@/lib/user-client-instance';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim();

export async function armOwnedPomoExitRequest(sessionId: string): Promise<void> {
  if (!supabaseUrl || !supabaseAnonKey) return;

  const {
    data: { session: authSession },
  } = await supabase.auth.getSession();
  const userId = authSession?.user.id;
  const accessToken = authSession?.access_token;
  const refreshToken = authSession?.refresh_token;
  if (!userId || !accessToken || !refreshToken) return;

  const ownerInstanceId = await resolveUserClientInstanceId(userId);
  if (!ownerInstanceId) return;

  await armPomoExitRequestAsync({
    supabaseUrl,
    supabaseAnonKey,
    accessToken,
    refreshToken,
    sessionId,
    userId,
    ownerInstanceId,
  });
}

export async function disarmOwnedPomoExitRequest(): Promise<void> {
  await disarmPomoExitRequestAsync();
}
