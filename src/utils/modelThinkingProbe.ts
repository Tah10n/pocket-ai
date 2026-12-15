import llamaPackageJson from 'llama.rn/package.json';
import type { ModelMetadata, ModelThinkingCapabilitySnapshot } from '../types/models';
import { getModelFileIdentity } from './modelRoles';

type ProbeFile = Parameters<typeof getModelFileIdentity>[0] & Pick<ModelMetadata, 'localPath'>;

export function isSameModelFile(left: ProbeFile, right: ProbeFile): boolean {
  return left.id === right.id && left.localPath === right.localPath
    && getModelFileIdentity(left) === getModelFileIdentity(right);
}

export function bindThinkingCapability(file: ProbeFile, result: ModelThinkingCapabilitySnapshot) {
  return { ...result, fileIdentity: getModelFileIdentity(file), runtimeVersion: llamaPackageJson.version };
}

export function isCurrentThinkingCapability(
  file: ProbeFile,
  result: Record<string, unknown>,
): result is Record<string, unknown> & { fileIdentity: string; runtimeVersion: string } {
  return Boolean(file.localPath) && result.runtimeVersion === llamaPackageJson.version
    && result.fileIdentity === getModelFileIdentity(file);
}

// A catalog response or a queued companion can be older than the probe. Only
// the registry can supply the result, including a negative result or its removal.
export function getInstalledThinkingCapability(file: ProbeFile, installed: ModelMetadata | undefined) {
  return installed?.thinkingCapability && installed.localPath && isSameModelFile(file, installed)
    ? installed.thinkingCapability
    : undefined;
}
