import type { ModelArtifactMetadata, ModelGgufMetadata } from '../types/models';
import { isManagedCompanionFileName, isProjectorFileName } from './modelProjectors';

// The downloader manages one file per artifact. A numbered llama.cpp split
// cannot be loaded independently, even when its first part contains metadata.
export function isSplitGgufFileName(value: string | undefined): boolean {
  if (typeof value !== 'string' || !/-of-/iu.test(value)) return false;
  const name = value.trim().split(/[\\/]/u).at(-1);
  const match = name && /^.+-([0-9]{5})-of-([0-9]{5})\.gguf$/iu.exec(name);
  if (!match) return false;
  const ordinal = Number(match[1]);
  const total = Number(match[2]);
  return total > 1 && ordinal >= 1 && ordinal <= total;
}

function downloadPath(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const path = value.trim().split(/[?#]/u, 1)[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/iu, '');
  if (!path.includes('%')) return path;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function isSplitGgufDownloadUrl(value: string | undefined): boolean {
  return isSplitGgufFileName(downloadPath(value));
}

// A draft directory can contain projectors, calibration data or a different
// draft architecture. Reject contradictory evidence even on older cached URLs.
export function isUnsupportedMtpDraft(
  artifact: Partial<Pick<ModelArtifactMetadata, 'remoteFileName' | 'downloadUrl'>>,
): boolean {
  return [artifact.remoteFileName, downloadPath(artifact.downloadUrl)].some(name => (
    typeof name === 'string' && (isSplitGgufFileName(name) || isProjectorFileName(name)
      || isManagedCompanionFileName(name, { allowDraft: true }))
  ));
}

export function isSplitOrManagedGgufFileName(name: string | undefined): boolean {
  return typeof name === 'string' && (isSplitGgufFileName(name) || isManagedCompanionFileName(name));
}

type GgufSelection = {
  resolvedFileName?: string;
  activeVariantId?: string;
  downloadUrl?: string;
  gguf?: Record<string, unknown>;
};

// Check the actual transfer URL even when a stale selection claims another file.
// A variant ID is only a filename fallback. It may also be an opaque key.
export function hasSplitOrManagedGgufSelection(model: GgufSelection): boolean {
  const resolved = typeof model.resolvedFileName === 'string' ? model.resolvedFileName.trim() : '';
  return isSplitOrManagedGgufFileName(resolved || model.activeVariantId)
    || isSplitOrManagedGgufFileName(downloadPath(model.downloadUrl));
}

/** Retain only recognized declarations, never arbitrary adapter metadata. */
export function getAdapterGguf(gguf?: Record<string, unknown> | null): ModelGgufMetadata | undefined {
  const type = gguf?.['general.type'];
  const adapter = gguf?.['adapter.type'];
  const declared = typeof type === 'string' && type.trim().toLowerCase() === 'adapter';
  const lora = typeof adapter === 'string' && adapter.trim().toLowerCase() === 'lora';
  if (!declared && !lora) return undefined;
  return {
    ...(declared ? { 'general.type': 'adapter' } : {}),
    ...(lora ? { 'adapter.type': 'lora' } : {}),
  };
}

export function hasNonStandaloneGgufSelection(model: GgufSelection): boolean {
  return getAdapterGguf(model.gguf) !== undefined || hasSplitOrManagedGgufSelection(model);
}
