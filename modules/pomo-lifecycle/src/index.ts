import { requireOptionalNativeModule } from 'expo-modules-core';

export type PomoExitRequest = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  userId: string;
  ownerInstanceId: string;
};

type NativePomoLifecycleModule = {
  armExitRequestAsync(input: PomoExitRequest): Promise<void>;
  disarmExitRequestAsync(): Promise<void>;
};

const NativePomoLifecycle = requireOptionalNativeModule<NativePomoLifecycleModule>('PomoLifecycle');

export async function armPomoExitRequestAsync(input: PomoExitRequest): Promise<void> {
  await NativePomoLifecycle?.armExitRequestAsync?.(input);
}

export async function disarmPomoExitRequestAsync(): Promise<void> {
  await NativePomoLifecycle?.disarmExitRequestAsync?.();
}
