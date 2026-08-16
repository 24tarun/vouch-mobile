import { File } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '@/lib/supabase';
import { deriveProofTimestampMetadata, type ProofCaptureAsset } from '@/lib/proof-timestamp-mobile';
import { prepareTaskProofMedia, type PreparedTaskProofMedia } from '@/lib/proof-media-preparation';
import { maxTaskProofBytes, taskProofSizeLabel } from '@/lib/proof-media-limits';
import type { AiVoucherQuota } from '@/lib/types';
import { formatAiVoucherQuotaExhaustedMessage } from '@/lib/ai-voucher-quota';
import type { TaskCommandErrorCode, TaskCommandResult } from '@/lib/tasks/task-transition-cache';

const MAX_TASK_PROOF_VIDEO_DURATION_MS = 15_000;

const ALLOWED_PROOF_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

interface ProofUploadSuccess {
  success: true;
  mediaKind: 'image' | 'video';
}

interface ProofUploadFailure {
  success: false;
  error: string;
}

interface TaskProofIntent {
  mediaKind: 'image' | 'video';
  mimeType: string;
  sizeBytes: number;
  durationMs: number | null;
  overlayTimestampText: string;
  proofOrigin: 'CAMERA' | 'LIBRARY' | 'UNKNOWN';
  proofTimestampAt: string;
  proofTimestampSource:
    | 'CAMERA_CAPTURE'
    | 'EXIF'
    | 'EMBEDDED_METADATA'
    | 'FILE_CREATION'
    | 'FILE_MODIFICATION'
    | 'ATTACHED';
  proofTimezone: string;
  captureAttestation?: string | null;
  captureLicense?: string | null;
}

interface TaskProofMeta extends TaskProofIntent {
  bucket: string;
  objectPath: string;
}

interface TaskProofUploadTarget {
  bucket: string;
  objectPath: string;
  uploadToken: string;
}

interface TaskProofInitResponse {
  success: boolean;
  error?: string;
  proofUploadTarget?: TaskProofUploadTarget;
}

interface TaskProofSimpleResponse {
  success: boolean;
  error?: string;
  code?: string;
  quota?: AiVoucherQuota;
}

interface TaskProofCaptureStartResponse extends TaskProofSimpleResponse {
  captureAttestation?: string;
}

interface TaskProofCaptureLicenseResponse extends TaskProofSimpleResponse {
  captureLicense?: string;
  expiresAt?: string;
}

export type TaskProofUploadResult = ProofUploadSuccess | ProofUploadFailure;
export type TaskProofRemoveResult = { success: true } | { success: false; error: string };
export type TaskProofPurgeResult = { success: true } | { success: false; error: string };
export type QueueAiEvalResult =
  | { success: true }
  | { success: false; error: string; code?: string; quota?: AiVoucherQuota };
export type RectificationNotificationKind =
  | 'REQUESTED'
  | 'UPDATED'
  | 'CANCELLED'
  | 'PROOF_REQUESTED'
  | 'PROOF_UPLOADED'
  | 'ESCALATED'
  | 'APPROVED'
  | 'DECLINED'
  | 'DIRECT_APPROVED';

function taskCommandFailureFromPayload(payload: Record<string, unknown> | null, fallback: string): TaskCommandResult {
  const rawCode = String(payload?.code ?? 'QUEUE_FAILED');
  const code: TaskCommandErrorCode = rawCode === 'AI_QUOTA_EXHAUSTED'
    ? 'QUOTA_EXHAUSTED'
    : ([
        'UNAUTHENTICATED', 'FORBIDDEN', 'STALE_STATUS', 'DEADLINE_PASSED',
        'PROOF_REQUIRED', 'INCOMPLETE_SUBTASKS', 'POSTPONE_USED',
        'INVALID_DEADLINE', 'QUOTA_EXHAUSTED', 'QUEUE_FAILED',
      ] as string[]).includes(rawCode)
      ? rawCode as TaskCommandErrorCode
      : 'QUEUE_FAILED';
  return {
    success: false,
    code,
    message: rawCode === 'AI_QUOTA_EXHAUSTED' && payload?.quota
      ? formatAiVoucherQuotaExhaustedMessage(payload.quota as AiVoucherQuota)
      : String(payload?.message ?? payload?.error ?? fallback),
  };
}

async function invokeTaskProofFunction<TResponse>(body: Record<string, unknown>) {
  const { data: sessionData } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!accessToken) {
    return {
      data: null as TResponse | null,
      error: { message: 'Please sign in again and retry.' } as unknown,
    };
  }

  if (!anonKey) {
    return {
      data: null as TResponse | null,
      error: { message: 'Missing EXPO_PUBLIC_SUPABASE_ANON_KEY.' } as unknown,
    };
  }

  if (!supabaseUrl) {
    return {
      data: null as TResponse | null,
      error: { message: 'Missing EXPO_PUBLIC_SUPABASE_URL.' } as unknown,
    };
  }

  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/task-proof-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });

    let parsed: unknown = null;
    try {
      parsed = await response.clone().json();
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      return {
        data: null as TResponse | null,
        error: {
          name: 'FunctionsHttpError',
          message: `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
          context: response,
          payload: parsed,
        } as unknown,
      };
    }

    return {
      data: (parsed as TResponse) ?? null,
      error: null,
    };
  } catch (error) {
    return {
      data: null as TResponse | null,
      error,
    };
  }
}

function storageContentType(mimeType: string): string {
  return mimeType;
}

function inferMimeTypeFromUri(uri: string, mediaKind: 'image' | 'video'): string {
  const normalized = uri.toLowerCase();
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg';
  if (normalized.endsWith('.png')) return 'image/png';
  if (normalized.endsWith('.webp')) return 'image/webp';
  if (normalized.endsWith('.heic')) return 'image/heic';
  if (normalized.endsWith('.heif')) return 'image/heif';
  if (normalized.endsWith('.mp4')) return 'video/mp4';
  if (normalized.endsWith('.mov') || normalized.endsWith('.qt')) return 'video/quicktime';
  if (normalized.endsWith('.webm')) return 'video/webm';
  return mediaKind === 'video' ? 'video/mp4' : 'image/jpeg';
}

async function invokeErrorMessage(error: unknown): Promise<string> {
  if (error && typeof error === 'object') {
    const candidate = error as Record<string, unknown>;
    const errorName = typeof candidate.name === 'string' ? candidate.name : '';
    const context = candidate.context;
    if (
      context
      && typeof context === 'object'
      && typeof (context as { text?: unknown }).text === 'function'
    ) {
      const response = context as Response;
      const statusPrefix = Number.isFinite(response.status)
        ? `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}: `
        : '';
      try {
        const payload = await response.clone().json() as { error?: unknown };
        if (typeof payload?.error === 'string' && payload.error.trim()) {
          return `${statusPrefix}${payload.error}`;
        }
      } catch {
        try {
          const rawText = await response.clone().text();
          if (rawText.trim()) return `${statusPrefix}${rawText}`;
        } catch {
          // ignore and fall back
        }
      }

      if (statusPrefix) {
        return `${statusPrefix}Edge function request failed.`;
      }
    }

    if (typeof candidate.message === 'string' && candidate.message.trim()) {
      return errorName ? `${errorName}: ${candidate.message}` : candidate.message;
    }
  }
  return 'Please try again.';
}

function invokeErrorPayload(error: unknown): TaskProofSimpleResponse | null {
  if (!error || typeof error !== 'object') return null;
  const payload = (error as { payload?: unknown }).payload;
  if (!payload || typeof payload !== 'object') return null;
  return payload as TaskProofSimpleResponse;
}

async function initProofUpload(taskId: string, proofIntent: TaskProofIntent): Promise<{ success: true; target: TaskProofUploadTarget } | { success: false; error: string }> {
  const { data, error } = await invokeTaskProofFunction<TaskProofInitResponse>({
    action: 'init',
    taskId,
    proofIntent,
  });

  if (error) {
    return { success: false, error: await invokeErrorMessage(error) };
  }

  if (!data?.success || !data.proofUploadTarget?.uploadToken) {
    return { success: false, error: data?.error || 'Could not create proof upload session.' };
  }

  return {
    success: true,
    target: data.proofUploadTarget,
  };
}

export async function beginTaskProofCapture(
  taskId: string,
  mediaKind: 'image' | 'video',
  startedAtMs: number,
): Promise<{ success: true; captureAttestation: string } | { success: false; error: string }> {
  const { data, error } = await invokeTaskProofFunction<TaskProofCaptureStartResponse>({
    action: 'begin-capture',
    taskId,
    mediaKind,
    startedAt: new Date(startedAtMs).toISOString(),
  });

  if (error) return { success: false, error: await invokeErrorMessage(error) };
  if (!data?.success || !data.captureAttestation) {
    return { success: false, error: data?.error || 'Could not start proof capture.' };
  }
  return { success: true, captureAttestation: data.captureAttestation };
}

const CAPTURE_LICENSE_STORAGE_KEY = 'vouch_capture_licenses_v1';

type StoredCaptureLicense = { captureLicense: string; expiresAt: string };

async function readCaptureLicensesAsync(): Promise<Record<string, StoredCaptureLicense>> {
  try {
    const raw = await AsyncStorage.getItem(CAPTURE_LICENSE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, StoredCaptureLicense>;
  } catch {
    return {};
  }
}

/**
 * Fetches and caches permission to start a proof capture without connectivity.
 *
 * `begin-capture` needs a live round trip at the moment the shutter fires, so a
 * user with no signal at 18:00:55 could not start a qualifying capture at all.
 * A license obtained earlier — while the app was online — closes that gap: the
 * device records the capture instant locally and presents both at upload time.
 * Safe to call opportunistically; expired entries are simply replaced.
 */
export async function ensureTaskProofCaptureLicense(taskId: string): Promise<string | null> {
  const licenses = await readCaptureLicensesAsync();
  const cached = licenses[taskId];
  if (cached && Date.parse(cached.expiresAt) > Date.now()) {
    return cached.captureLicense;
  }

  const { data, error } = await invokeTaskProofFunction<TaskProofCaptureLicenseResponse>({
    action: 'issue-capture-license',
    taskId,
  });

  if (error || !data?.success || !data.captureLicense || !data.expiresAt) return null;

  const next = { ...licenses, [taskId]: { captureLicense: data.captureLicense, expiresAt: data.expiresAt } };
  // Drop anything already expired so this map cannot grow without bound.
  for (const [key, value] of Object.entries(next)) {
    if (!(Date.parse(value?.expiresAt ?? '') > Date.now())) delete next[key];
  }

  try {
    await AsyncStorage.setItem(CAPTURE_LICENSE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A cache write failure only costs the offline fallback, not the capture.
  }

  return data.captureLicense;
}

export async function readTaskProofCaptureLicense(taskId: string): Promise<string | null> {
  const licenses = await readCaptureLicensesAsync();
  const cached = licenses[taskId];
  if (!cached || !(Date.parse(cached.expiresAt) > Date.now())) return null;
  return cached.captureLicense;
}

async function finalizeProofUpload(taskId: string, proofMeta: TaskProofMeta): Promise<{ success: true } | { success: false; error: string }> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'finalize',
    taskId,
    proofMeta,
  });

  if (error) {
    return { success: false, error: await invokeErrorMessage(error) };
  }

  if (!data?.success) {
    return { success: false, error: data?.error || 'Could not finalize proof upload.' };
  }

  return { success: true };
}

async function markProofUploadFailed(taskId: string, proofMeta: { bucket: string; objectPath: string }): Promise<void> {
  await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'fail',
    taskId,
    proofMeta,
  });
}

export async function purgeTaskProofForFinalState(taskId: string): Promise<TaskProofPurgeResult> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'purge-final',
    taskId,
  });

  if (error) {
    return { success: false, error: await invokeErrorMessage(error) };
  }

  if (!data?.success) {
    return { success: false, error: data?.error || 'Could not purge proof for final state.' };
  }

  return { success: true };
}

export async function queueAiEvalForTask(taskId: string): Promise<QueueAiEvalResult> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'queue-ai-eval',
    taskId,
  });

  if (error) {
    const payload = invokeErrorPayload(error);
    if (payload?.code === 'AI_QUOTA_EXHAUSTED' && payload.quota) {
      return {
        success: false,
        code: payload.code,
        quota: payload.quota,
        error: formatAiVoucherQuotaExhaustedMessage(payload.quota),
      };
    }
    return {
      success: false,
      error: await invokeErrorMessage(error),
      code: payload?.code,
      quota: payload?.quota,
    };
  }

  if (!data?.success) {
    return { success: false, error: data?.error || 'Could not queue AI evaluation.' };
  }

  return { success: true };
}

export async function completeAndQueueTaskCommand(
  taskId: string,
  clientActionAt: string,
  actorUserClientInstanceId?: string | null,
): Promise<TaskCommandResult> {
  const { data, error } = await invokeTaskProofFunction<TaskCommandResult>({
    action: 'complete-task-command',
    taskId,
    clientActionAt,
    actorUserClientInstanceId: actorUserClientInstanceId ?? null,
  });
  if (error) {
    const payload = invokeErrorPayload(error);
    return taskCommandFailureFromPayload(
      payload as unknown as Record<string, unknown> | null,
      await invokeErrorMessage(error),
    );
  }
  return data?.success
    ? data
    : taskCommandFailureFromPayload(data as unknown as Record<string, unknown> | null, 'Could not complete task.');
}

export async function submitAndQueueAiAppealCommand(
  taskId: string,
  actorUserClientInstanceId?: string | null,
): Promise<TaskCommandResult> {
  const { data, error } = await invokeTaskProofFunction<TaskCommandResult>({
    action: 'submit-ai-appeal-command',
    taskId,
    actorUserClientInstanceId: actorUserClientInstanceId ?? null,
  });
  if (error) {
    const payload = invokeErrorPayload(error);
    return taskCommandFailureFromPayload(
      payload as unknown as Record<string, unknown> | null,
      await invokeErrorMessage(error),
    );
  }
  return data?.success
    ? data
    : taskCommandFailureFromPayload(data as unknown as Record<string, unknown> | null, 'Could not submit AI appeal.');
}

export async function queueAiRectificationEval(
  taskId: string,
  requestId: string,
): Promise<QueueAiEvalResult> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'queue-rectification-ai-eval',
    taskId,
    requestId,
  });
  if (error) return { success: false, error: await invokeErrorMessage(error) };
  if (!data?.success) return { success: false, error: data?.error || 'Could not queue AI rectification review.' };
  return { success: true };
}

export async function queueRectificationNotification(
  taskId: string,
  requestId: string | null,
  kind: RectificationNotificationKind,
): Promise<{ success: true } | { success: false; error: string }> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'queue-rectification-notification',
    taskId,
    requestId: requestId || undefined,
    kind,
  });
  if (error) return { success: false, error: await invokeErrorMessage(error) };
  if (!data?.success) return { success: false, error: data?.error || 'Could not queue rectification notification.' };
  return { success: true };
}

export async function removeCurrentTaskProofAsset(taskId: string): Promise<TaskProofRemoveResult> {
  const { data, error } = await invokeTaskProofFunction<TaskProofSimpleResponse>({
    action: 'remove-current',
    taskId,
  });

  if (error) {
    return { success: false, error: await invokeErrorMessage(error) };
  }

  if (!data?.success) {
    return { success: false, error: data?.error || 'Could not remove proof.' };
  }

  return { success: true };
}

export async function uploadTaskProofAsset(taskId: string, asset: ProofCaptureAsset): Promise<TaskProofUploadResult> {
  let preparedMedia: PreparedTaskProofMedia | null = null;
  try {
    if (!asset.uri) {
      return { success: false, error: 'Selected media is missing a file path.' };
    }

    const mediaKind: 'image' | 'video' = asset.type === 'video' ? 'video' : 'image';
    const originalMimeType = (asset.mimeType || inferMimeTypeFromUri(asset.uri, mediaKind)).toLowerCase();
    if (!ALLOWED_PROOF_MIME_TYPES.has(originalMimeType)) {
      return { success: false, error: 'Please use JPG, PNG, WEBP, HEIC, MP4, MOV, or WEBM.' };
    }

    const durationMs = mediaKind === 'video'
      ? Math.round(Number(asset.duration ?? 0))
      : null;

    if (mediaKind === 'video' && (!Number.isFinite(durationMs) || !durationMs || durationMs <= 0)) {
      return { success: false, error: 'Could not read video duration. Try another clip.' };
    }

    if (mediaKind === 'video' && Number(durationMs ?? 0) > MAX_TASK_PROOF_VIDEO_DURATION_MS) {
      return { success: false, error: 'Video proof must be 15 seconds or less.' };
    }

    let fileModificationTimeMs: number | null = null;
    let fileCreationTimeMs: number | null = null;
    try {
      const file = new File(asset.uri);
      fileModificationTimeMs = file.modificationTime ?? null;
      fileCreationTimeMs = file.creationTime ?? null;
    } catch {
      // keep null timestamps; helper will fall back safely
    }

    preparedMedia = await prepareTaskProofMedia({
      asset,
      mediaKind,
      mimeType: originalMimeType,
      durationMs,
    });

    const mimeType = preparedMedia.mimeType;
    const fileResponse = await fetch(preparedMedia.uri);
    if (!fileResponse.ok) {
      return { success: false, error: 'Could not read selected media.' };
    }

    const fileBytes = await fileResponse.arrayBuffer();
    const sizeBytes = fileBytes.byteLength;
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      return { success: false, error: 'Selected media size is invalid.' };
    }

    if (sizeBytes > maxTaskProofBytes(mediaKind)) {
      return {
        success: false,
        error: `Could not reduce this ${mediaKind} below ${taskProofSizeLabel(mediaKind)}.`,
      };
    }

    const proofTimestamp = deriveProofTimestampMetadata({
      asset,
      mimeType,
      fileBuffer: fileBytes,
      fileModificationTimeMs,
      fileCreationTimeMs,
    });

    const proofIntent: TaskProofIntent = {
      mediaKind,
      mimeType,
      sizeBytes,
      durationMs,
      overlayTimestampText: proofTimestamp.overlayTimestampText,
      proofOrigin: proofTimestamp.origin,
      proofTimestampAt: proofTimestamp.timestampAt,
      proofTimestampSource: proofTimestamp.timestampSource,
      proofTimezone: proofTimestamp.timeZone,
      captureAttestation: asset.proofCaptureAttestation ?? null,
      // Only consulted by the server when there is no server attestation, i.e.
      // when the device was offline at capture time.
      captureLicense: asset.proofCaptureLicense ?? null,
    };

    const initResult = await initProofUpload(taskId, proofIntent);
    if (!initResult.success) {
      return { success: false, error: initResult.error };
    }

    const { bucket, objectPath, uploadToken } = initResult.target;

    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .uploadToSignedUrl(objectPath, uploadToken, fileBytes, {
        contentType: storageContentType(mimeType),
      });

    if (uploadError) {
      await markProofUploadFailed(taskId, { bucket, objectPath });
      return { success: false, error: uploadError.message || 'Upload failed.' };
    }

    const finalizeResult = await finalizeProofUpload(taskId, {
      ...proofIntent,
      bucket,
      objectPath,
    });

    if (!finalizeResult.success) {
      await markProofUploadFailed(taskId, { bucket, objectPath });
      return { success: false, error: finalizeResult.error };
    }

    return { success: true, mediaKind };
  } catch (error: unknown) {
    return { success: false, error: await invokeErrorMessage(error) };
  } finally {
    preparedMedia?.cleanup();
  }
}
