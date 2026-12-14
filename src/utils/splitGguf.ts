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

export function isSplitGgufDownloadUrl(value: string | undefined): boolean {
  if (typeof value !== 'string' || !/(?:-of-|%)/iu.test(value)) return false;
  const path = value.trim().split(/[?#]/u, 1)[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/iu, '');
  try {
    return isSplitGgufFileName(decodeURIComponent(path));
  } catch {
    return isSplitGgufFileName(path);
  }
}

export function hasSplitGgufSelection(model: {
  resolvedFileName?: string;
  activeVariantId?: string;
  downloadUrl?: string;
}): boolean {
  const resolved = typeof model.resolvedFileName === 'string' ? model.resolvedFileName.trim() : '';
  return isSplitGgufFileName(resolved || model.activeVariantId)
    || isSplitGgufDownloadUrl(model.downloadUrl);
}
