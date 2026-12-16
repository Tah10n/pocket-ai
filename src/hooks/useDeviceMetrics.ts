import { AccessibilityInfo } from 'react-native';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Device from 'expo-device';
import DeviceInfo from 'react-native-device-info';
import { resolveConservativeAvailableMemoryBudget } from '../memory/budget';
import { registry } from '../services/LocalStorageRegistry';
import { getFreshMemorySnapshot } from '../services/SystemMetricsService';
import { LifecycleStatus } from '../types/models';
import { DECIMAL_GIGABYTE } from '../utils/modelSize';
import { motionTokens } from '../utils/themeTokens';

export interface DeviceMetrics {
  storage: {
    totalBytes: number;
    usedBytes: number | null;
    freeBytes: number | null;
    downloadedModelsBytes: number;
    totalGB: number;
    usedGB: number | null;
    freeGB: number | null;
    downloadedModelsGB: number;
    downloadedModelsCount: number;
    usedPercentage: number | null;
  };
  ram: {
    totalBytes: number;
    usedBytes: number | null;
    availableBytes: number | null;
    availableBudgetBytes: number | null;
    freeBytes: number | null;
    appUsedBytes: number;
    totalGB: number;
    usedGB: number | null;
    freeGB: number | null;
    appUsedGB: number;
    usedPercentage: number | null;
    source: 'system' | 'process';
  };
}

interface UseDeviceMetricsOptions {
  enabled?: boolean;
  refreshIntervalMs?: number;
  loadedModelId?: string;
}

export interface MotionPreferences {
  prefersReducedMotion: boolean;
  isWeakDevice: boolean;
  motionPreset: 'full' | 'reduced' | 'minimal';
  routeDurationMs: number;
  sheetDurationMs: number;
  inlineRevealDurationMs: number;
  feedbackDurationMs: number;
}

function bytesToGb(value: number) {
  return value / DECIMAL_GIGABYTE;
}

function buildMotionPreferences(prefersReducedMotion: boolean, totalMemoryBytes: number): MotionPreferences {
  const totalMemoryGb = bytesToGb(totalMemoryBytes);
  const isWeakDevice = totalMemoryGb > 0 && totalMemoryGb <= motionTokens.weakDeviceMemoryGb;
  const motionPreset = prefersReducedMotion
    ? 'minimal'
    : isWeakDevice
      ? 'reduced'
      : 'full';

  return {
    prefersReducedMotion,
    isWeakDevice,
    motionPreset,
    routeDurationMs: motionPreset === 'full' ? motionTokens.routeTransitionMs : 0,
    sheetDurationMs: motionPreset === 'full' ? motionTokens.sheetTransitionMs : motionPreset === 'reduced' ? 160 : 0,
    inlineRevealDurationMs: motionPreset === 'full' ? motionTokens.inlineRevealMs : motionPreset === 'reduced' ? 120 : 0,
    feedbackDurationMs: motionPreset === 'full' ? motionTokens.feedbackMs : motionPreset === 'reduced' ? 100 : 0,
  };
}

export const useDeviceMetrics = (options: UseDeviceMetricsOptions = {}) => {
  const {
    enabled = true,
    refreshIntervalMs = 15000,
    loadedModelId,
  } = options;
  const [metrics, setMetrics] = useState<DeviceMetrics | null>(null);
  const activeRequest = useRef<'disabled' | symbol | null>('disabled');

  const loadMetrics = useCallback(async () => {
    if (activeRequest.current !== null) {
      return;
    }

    const request = Symbol();
    activeRequest.current = request;
    try {
      // The shared cache may still describe the previous model or a short-lived
      // allocation during loading. The visible meter already throttles its own polls.
      const systemMemorySnapshot = await getFreshMemorySnapshot(0, { afterInFlight: true }).catch(() => null);
      if (activeRequest.current !== request) return;
      const [
        totalMemoryBytes,
        usedMemoryBytes,
        reportedTotalDiskBytes,
        reportedFreeDiskBytes,
      ] = await Promise.all([
        DeviceInfo.getTotalMemory().catch(() => Device.totalMemory ?? 0),
        DeviceInfo.getUsedMemory().catch(() => 0),
        DeviceInfo.getTotalDiskCapacity().catch(() => 0),
        DeviceInfo.getFreeDiskStorage().catch(() => null),
      ]);

      const isSystemMemoryAvailable = systemMemorySnapshot !== null;
      const resolvedTotalMemoryBytes = systemMemorySnapshot?.totalBytes ?? totalMemoryBytes;
      const resolvedUsedMemoryBytes = systemMemorySnapshot?.usedBytes ?? null;
      const resolvedAvailableMemoryBytes = systemMemorySnapshot?.availableBytes ?? null;
      const resolvedAvailableBudgetBytes = systemMemorySnapshot
        ? resolveConservativeAvailableMemoryBudget(systemMemorySnapshot)
        : null;
      const resolvedFreeMemoryBytes = systemMemorySnapshot?.freeBytes ?? null;
      // Prefer live resident bytes for the UI card because Android can throttle
      // PSS sampling and return stale values across rapid polls.
      const appUsedMemoryBytes = systemMemorySnapshot?.appResidentBytes
        ?? systemMemorySnapshot?.appUsedBytes
        ?? usedMemoryBytes;
      const totalMemoryGB = bytesToGb(resolvedTotalMemoryBytes);
      const usedMemoryGB = resolvedUsedMemoryBytes === null ? null : bytesToGb(resolvedUsedMemoryBytes);
      const freeMemoryGB = resolvedFreeMemoryBytes === null ? null : bytesToGb(resolvedFreeMemoryBytes);
      const appUsedMemoryGB = bytesToGb(appUsedMemoryBytes);
      const totalDiskBytes = Number.isFinite(reportedTotalDiskBytes) && reportedTotalDiskBytes > 0
        ? reportedTotalDiskBytes : 0;
      // An unavailable reading (including DeviceInfo's -1 sentinel) cannot imply a full disk.
      const freeDiskBytes = totalDiskBytes > 0 && typeof reportedFreeDiskBytes === 'number'
        && reportedFreeDiskBytes >= 0 && reportedFreeDiskBytes <= totalDiskBytes
        ? reportedFreeDiskBytes : null;
      const usedDiskBytes = freeDiskBytes === null ? null : totalDiskBytes - freeDiskBytes;
      const downloadedModels = registry.getModels().filter((model) => (
        model.lifecycleStatus === LifecycleStatus.DOWNLOADED
        || model.lifecycleStatus === LifecycleStatus.ACTIVE
      ));
      const downloadedModelsBytes = downloadedModels.reduce((sum, model) => (
        sum + Math.max(model.size ?? 0, 0)
      ), 0);

      if (activeRequest.current !== request) {
        return;
      }

      setMetrics({
        storage: {
          totalBytes: totalDiskBytes,
          usedBytes: usedDiskBytes,
          freeBytes: freeDiskBytes,
          downloadedModelsBytes,
          totalGB: bytesToGb(totalDiskBytes),
          usedGB: usedDiskBytes === null ? null : bytesToGb(usedDiskBytes),
          freeGB: freeDiskBytes === null ? null : bytesToGb(freeDiskBytes),
          downloadedModelsGB: bytesToGb(downloadedModelsBytes),
          downloadedModelsCount: downloadedModels.length,
          usedPercentage: usedDiskBytes === null ? null : (usedDiskBytes / totalDiskBytes) * 100,
        },
        ram: {
          totalBytes: resolvedTotalMemoryBytes,
          usedBytes: resolvedUsedMemoryBytes,
          availableBytes: resolvedAvailableMemoryBytes,
          availableBudgetBytes: resolvedAvailableBudgetBytes,
          freeBytes: resolvedFreeMemoryBytes,
          appUsedBytes: appUsedMemoryBytes,
          totalGB: totalMemoryGB,
          usedGB: usedMemoryGB,
          freeGB: freeMemoryGB,
          appUsedGB: appUsedMemoryGB,
          usedPercentage: isSystemMemoryAvailable && usedMemoryGB !== null && totalMemoryGB > 0
            ? (usedMemoryGB / totalMemoryGB) * 100
            : null,
          source: isSystemMemoryAvailable ? 'system' : 'process',
        },
      });
    } catch (error) {
      console.warn('[useDeviceMetrics] Failed to load device metrics', error);

      if (activeRequest.current !== request) {
        return;
      }

      setMetrics({
        storage: {
          totalBytes: 0,
          usedBytes: null,
          freeBytes: null,
          downloadedModelsBytes: 0,
          totalGB: 0,
          usedGB: null,
          freeGB: null,
          downloadedModelsGB: 0,
          downloadedModelsCount: 0,
          usedPercentage: null,
        },
        ram: {
          totalBytes: 0,
          usedBytes: null,
          availableBytes: null,
          availableBudgetBytes: null,
          freeBytes: null,
          appUsedBytes: 0,
          totalGB: 0,
          usedGB: null,
          freeGB: null,
          appUsedGB: 0,
          usedPercentage: null,
          source: 'process',
        },
      });
    } finally {
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    // Invalidate the previous reading before painting another model's name.
    setMetrics(null);
    if (!enabled) return;

    activeRequest.current = null;
    void loadMetrics();
    const intervalId = setInterval(() => {
      void loadMetrics();
    }, refreshIntervalMs);

    return () => {
      activeRequest.current = 'disabled';
      clearInterval(intervalId);
    };
  }, [enabled, loadedModelId, loadMetrics, refreshIntervalMs]);

  return { metrics, refresh: loadMetrics };
};

export function useMotionPreferences() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [totalMemoryBytes, setTotalMemoryBytes] = useState(() => Device.totalMemory ?? 0);

  useEffect(() => {
    let isMounted = true;

    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (isMounted) {
        setPrefersReducedMotion(enabled);
      }
    });

    void DeviceInfo.getTotalMemory()
      .then((value) => {
        if (isMounted) {
          setTotalMemoryBytes(value);
        }
      })
      .catch(() => {
        if (isMounted) {
          setTotalMemoryBytes(Device.totalMemory ?? 0);
        }
      });

    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setPrefersReducedMotion(enabled);
    });

    return () => {
      isMounted = false;
      subscription.remove();
    };
  }, []);

  return useMemo(
    () => buildMotionPreferences(prefersReducedMotion, totalMemoryBytes),
    [prefersReducedMotion, totalMemoryBytes],
  );
}
