import { resolveConservativeAvailableMemoryBudget } from '../memory/budget';
import { getSystemMemorySnapshot } from './SystemMetricsService';

type AdmissionOptions = {
  requiredBytes: number;
  assertCurrent: () => void;
  validateFile: () => Promise<string>;
  memoryError: (code: 'memory_unknown' | 'memory_insufficient') => Error;
};

async function readMemory({ assertCurrent, memoryError }: AdmissionOptions) {
  assertCurrent();
  const snapshot = await getSystemMemorySnapshot().catch(() => null);
  assertCurrent();
  if (!snapshot) throw memoryError('memory_unknown');
  if (snapshot.lowMemory || snapshot.pressureLevel === 'critical') {
    throw memoryError('memory_insufficient');
  }
  const budget = resolveConservativeAvailableMemoryBudget(snapshot, { strictFreeCap: true });
  if (budget === null) throw memoryError('memory_unknown');
  return { snapshot, budget };
}

async function confirmAndroidMemoryRecovery(options: AdmissionOptions) {
  const { snapshot, budget } = await readMemory(options);
  options.assertCurrent();
  // Losing the original limiting measurement is not evidence of recovery.
  if (snapshot.platform !== 'android' || snapshot.freeBytes === undefined
    || !Number.isFinite(snapshot.freeBytes) || snapshot.freeBytes < 0) {
    throw options.memoryError('memory_unknown');
  }
  if (snapshot.pressureLevel !== 'normal' || budget < options.requiredBytes) {
    throw options.memoryError('memory_insufficient');
  }
}

/** Validate the file and live memory after detaching chat, immediately before native init. */
export async function validateAuxiliaryModelBeforeInit(options: AdmissionOptions): Promise<void> {
  const { assertCurrent, validateFile, requiredBytes, memoryError } = options;
  assertCurrent();
  await validateFile();
  const { snapshot, budget } = await readMemory(options);
  assertCurrent();
  if (budget >= requiredBytes) return;

  // Android may still be reclaiming file cache after chat detaches. Only an isolated
  // MemFree shortfall warrants a wait. The uncapped figure can never authorize a load.
  const mayRecover = snapshot.platform === 'android' && snapshot.pressureLevel === 'normal' && snapshot.freeBytes === budget;
  const otherLimits = mayRecover
    ? resolveConservativeAvailableMemoryBudget({ ...snapshot, freeBytes: undefined }, { strictFreeCap: true })
    : null;
  if (otherLimits === null || otherLimits < requiredBytes) throw memoryError('memory_insufficient');
  await new Promise<void>(resolve => setTimeout(resolve, 250));
  await confirmAndroidMemoryRecovery(options);
  assertCurrent();
  await validateFile();
  await confirmAndroidMemoryRecovery(options);
  assertCurrent();
}
