import { resolveConservativeAvailableMemoryBudget } from '../memory/budget';
import { getFreshMemorySnapshot } from './SystemMetricsService';

type AdmissionOptions = {
  requiredBytes: number;
  assertCurrent: () => void;
  validateFile: () => Promise<string>;
  memoryError: (code: 'memory_unknown' | 'memory_insufficient') => Error;
};

async function readMemory({ assertCurrent, memoryError }: AdmissionOptions) {
  assertCurrent();
  // An in-flight UI measurement can still describe the previous context or
  // predate the file integrity check. Both low and high stale readings matter.
  const snapshot = await getFreshMemorySnapshot(0, { afterInFlight: true }).catch(() => null);
  assertCurrent();
  if (!snapshot) throw memoryError('memory_unknown');
  if (snapshot.lowMemory || snapshot.pressureLevel === 'critical') {
    throw memoryError('memory_insufficient');
  }
  const budget = resolveConservativeAvailableMemoryBudget(snapshot, { strictFreeCap: true });
  if (budget === null) throw memoryError('memory_unknown');
  return { snapshot, budget };
}

async function readAndroidRecovery(options: AdmissionOptions) {
  const { snapshot, budget } = await readMemory(options);
  options.assertCurrent();
  // Losing the original limiting measurement is not evidence of recovery.
  if (snapshot.platform !== 'android' || snapshot.freeBytes === undefined
    || !Number.isFinite(snapshot.freeBytes) || snapshot.freeBytes < 0) {
    throw options.memoryError('memory_unknown');
  }
  if (snapshot.pressureLevel !== 'normal') throw options.memoryError('memory_insufficient');
  return { snapshot, budget };
}

/** Validate the file and live memory after detaching chat, immediately before native init. */
export async function validateAuxiliaryModelBeforeInit(options: AdmissionOptions): Promise<void> {
  const { assertCurrent, validateFile, requiredBytes, memoryError } = options;
  assertCurrent();
  await validateFile();
  let reading = await readMemory(options);
  assertCurrent();
  if (reading.budget >= requiredBytes) return;

  // Android may still be reclaiming file cache after chat detaches. Only an isolated
  // MemFree shortfall warrants a wait. The uncapped figure can never authorize a load.
  for (const delayMs of [250, 500]) {
    const { snapshot, budget } = reading;
    if (snapshot.platform !== 'android' || snapshot.pressureLevel !== 'normal' || snapshot.freeBytes !== budget) break;
    const otherLimits = resolveConservativeAvailableMemoryBudget(
      { ...snapshot, freeBytes: undefined }, { strictFreeCap: true },
    );
    if (otherLimits === null || otherLimits < requiredBytes) break;

    await new Promise<void>(resolve => setTimeout(resolve, delayMs));
    reading = await readAndroidRecovery(options);
    assertCurrent();
    if (reading.budget < requiredBytes) continue;

    await validateFile();
    const confirmed = await readAndroidRecovery(options);
    assertCurrent();
    if (confirmed.budget >= requiredBytes) return;
    // Losing the recovered budget during verification ends this attempt.
    break;
  }
  throw memoryError('memory_insufficient');
}
