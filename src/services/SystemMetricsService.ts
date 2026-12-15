import { NativeModules, Platform } from 'react-native';
import { performanceMonitor } from './PerformanceMonitor';

export type MemoryPressureLevel = 'normal' | 'warning' | 'critical' | 'unknown';

export interface SystemMemorySnapshot {
  timestampMs: number;
  platform: 'android' | 'ios' | 'unknown';
  totalBytes: number;
  availableBytes: number;
  freeBytes?: number;
  usedBytes: number;
  appUsedBytes: number;
  appResidentBytes?: number;
  appPssBytes?: number;
  lowMemory: boolean;
  pressureLevel: MemoryPressureLevel;
  thresholdBytes: number;
  advertisedMemoryBytes?: number;
  processAvailableBytes?: number;
  reclaimableBytes?: number;
}

interface NativeSystemMetricsModule {
  getMemorySnapshot(): Promise<Partial<SystemMemorySnapshot>>;
  getCacheDirectorySize?: () => Promise<unknown>;
  invalidateCacheDirectorySizeMeasurement?: () => void;
}

function toSafeByteCount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function toOptionalByteCount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function toOptionalPositiveByteCount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function normalizePressureLevel(value: unknown): MemoryPressureLevel {
  return value === 'normal' || value === 'warning' || value === 'critical' || value === 'unknown'
    ? value
    : 'unknown';
}

function derivePressureLevel({
  lowMemory,
  totalBytes,
  availableBytes,
}: {
  lowMemory: boolean;
  totalBytes: number;
  availableBytes: number;
}): MemoryPressureLevel {
  if (lowMemory) {
    return 'critical';
  }

  if (totalBytes <= 0 || availableBytes <= 0) {
    return 'unknown';
  }

  const ratio = availableBytes / totalBytes;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return 'unknown';
  }

  if (ratio <= 0.08) {
    return 'critical';
  }

  if (ratio <= 0.15) {
    return 'warning';
  }

  return 'normal';
}

function normalizePlatform(): SystemMemorySnapshot['platform'] {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    return Platform.OS;
  }

  return 'unknown';
}

function resolveSystemMetricsModule(): NativeSystemMetricsModule | null {
  const nativeModule = NativeModules.SystemMetrics as NativeSystemMetricsModule | undefined;
  if (!nativeModule || typeof nativeModule.getMemorySnapshot !== 'function') {
    return null;
  }

  return nativeModule;
}

let cachedSnapshot: SystemMemorySnapshot | null = null;
let inflightSnapshotPromise: Promise<SystemMemorySnapshot | null> | null = null;

type AppCacheDirectorySizeRequest = {
  generation: number;
  promise: Promise<number | null>;
};

let appCacheDirectorySizeGeneration = 0;
let inflightAppCacheDirectorySizeRequest: AppCacheDirectorySizeRequest | null = null;

async function readNativeSnapshot(): Promise<SystemMemorySnapshot | null> {
  const platform = normalizePlatform();
  const nativeModule = resolveSystemMetricsModule();
  if (!nativeModule) {
    return null;
  }

  const snapshot = await nativeModule.getMemorySnapshot();
  const totalBytes = toSafeByteCount(snapshot.totalBytes);
  const availableBytes = toSafeByteCount(snapshot.availableBytes);
  const freeBytes = toOptionalByteCount(snapshot.freeBytes);
  const usedBytesBase = freeBytes ?? availableBytes;
  const usedBytesCandidate = toOptionalByteCount(snapshot.usedBytes);
  const usedBytes = toSafeByteCount(usedBytesCandidate ?? totalBytes - usedBytesBase);
  const appResidentBytesRaw = toSafeByteCount(snapshot.appResidentBytes);
  const appPssBytesRaw = toSafeByteCount(snapshot.appPssBytes);
  const appResidentBytes = appResidentBytesRaw > 0 ? appResidentBytesRaw : undefined;
  const appPssBytes = appPssBytesRaw > 0 ? appPssBytesRaw : undefined;
  const appUsedBytes = appPssBytes || appResidentBytes || toSafeByteCount(snapshot.appUsedBytes);
  const advertisedMemoryBytes = toOptionalPositiveByteCount(snapshot.advertisedMemoryBytes);
  const processAvailableBytes = toOptionalPositiveByteCount(snapshot.processAvailableBytes);
  const lowMemory = snapshot.lowMemory === true;
  const timestampMs = typeof snapshot.timestampMs === 'number' && Number.isFinite(snapshot.timestampMs) && snapshot.timestampMs > 0
    ? Math.round(snapshot.timestampMs)
    : Date.now();
  const thresholdBytes = toSafeByteCount(snapshot.thresholdBytes);
  const pressureLevel = normalizePressureLevel(snapshot.pressureLevel);

  if (totalBytes <= 0) {
    return null;
  }

  return {
    timestampMs,
    platform,
    totalBytes,
    availableBytes: Math.min(availableBytes, totalBytes),
    freeBytes: freeBytes === undefined ? undefined : Math.min(freeBytes, totalBytes),
    usedBytes: Math.min(Math.max(usedBytes, 0), totalBytes),
    appUsedBytes: Math.min(Math.max(appUsedBytes, 0), totalBytes),
    appResidentBytes: appResidentBytes === undefined ? undefined : Math.min(appResidentBytes, totalBytes),
    appPssBytes: appPssBytes === undefined ? undefined : Math.min(appPssBytes, totalBytes),
    lowMemory,
    pressureLevel: pressureLevel === 'unknown'
      ? derivePressureLevel({ lowMemory, totalBytes, availableBytes })
      : pressureLevel,
    thresholdBytes,
    advertisedMemoryBytes,
    processAvailableBytes,
  };
}

export async function getFreshMemorySnapshot(
  maxAgeMs: number,
  options?: { afterInFlight?: boolean },
): Promise<SystemMemorySnapshot | null> {
  // A model swap or focus change can happen during a sample. Wait for that
  // request to settle, then let all waiting callers share the next one.
  if (options?.afterInFlight && inflightSnapshotPromise) {
    await inflightSnapshotPromise.catch(() => null);
    return getFreshMemorySnapshot(0);
  }
  const now = Date.now();

  if (cachedSnapshot && Number.isFinite(maxAgeMs) && maxAgeMs > 0 && now - cachedSnapshot.timestampMs <= maxAgeMs) {
    return cachedSnapshot;
  }

  // Coalesce concurrent requests into a single native call
  if (inflightSnapshotPromise) {
    return inflightSnapshotPromise;
  }

  inflightSnapshotPromise = readNativeSnapshot().then((snapshot) => {
    cachedSnapshot = snapshot;
    inflightSnapshotPromise = null;
    return snapshot;
  }).catch((error) => {
    inflightSnapshotPromise = null;
    throw error;
  });

  return inflightSnapshotPromise;
}

export async function getSystemMemorySnapshot(): Promise<SystemMemorySnapshot | null> {
  return getFreshMemorySnapshot(0);
}

export function invalidateAppCacheDirectorySizeMeasurement(): void {
  appCacheDirectorySizeGeneration += 1;
  inflightAppCacheDirectorySizeRequest = null;

  if (Platform.OS !== 'android') {
    return;
  }

  const nativeModule = resolveSystemMetricsModule();
  if (!nativeModule || typeof nativeModule.invalidateCacheDirectorySizeMeasurement !== 'function') {
    return;
  }

  try {
    nativeModule.invalidateCacheDirectorySizeMeasurement();
  } catch {
    performanceMonitor.incrementCounter('storage.cacheScan.nativeInvalidationFailed', 1);
  }
}

export function getAppCacheDirectorySizeBytes(): Promise<number | null> {
  if (Platform.OS !== 'android') {
    return Promise.resolve(null);
  }

  const nativeModule = resolveSystemMetricsModule();
  if (!nativeModule || typeof nativeModule.getCacheDirectorySize !== 'function') {
    return Promise.resolve(null);
  }

  const generation = appCacheDirectorySizeGeneration;
  const existingRequest = inflightAppCacheDirectorySizeRequest;
  if (existingRequest && existingRequest.generation === generation) {
    performanceMonitor.incrementCounter('storage.cacheScan.deduped', 1, {
      level: 'native_bridge',
    });
    return existingRequest.promise;
  }

  performanceMonitor.incrementCounter('storage.cacheScan.native', 1);

  const nativeRequest = (async () => {
    const sizeBytes = await nativeModule.getCacheDirectorySize!();
    return toOptionalByteCount(sizeBytes) ?? null;
  })();
  let sharedRequest!: Promise<number | null>;
  const clearIfCurrent = () => {
    if (inflightAppCacheDirectorySizeRequest?.promise === sharedRequest) {
      inflightAppCacheDirectorySizeRequest = null;
    }
  };
  sharedRequest = nativeRequest.then(
    (sizeBytes) => {
      clearIfCurrent();
      return sizeBytes;
    },
    (error) => {
      clearIfCurrent();
      throw error;
    },
  );
  inflightAppCacheDirectorySizeRequest = {
    generation,
    promise: sharedRequest,
  };

  return sharedRequest;
}
