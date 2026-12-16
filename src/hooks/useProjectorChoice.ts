import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { registry } from '../services/LocalStorageRegistry';
import { modelCatalogService } from '../services/ModelCatalogService';
import type { ModelDownloadRequestOptions } from '../types/downloads';
import type { ModelMetadata } from '../types/models';
import { clearProjectorScopedMemoryFit, shouldClearProjectorScopedMemoryFit } from '../utils/projectorMemoryFitInvalidation';

type PendingDownload = { downloadOptions?: ModelDownloadRequestOptions };
type ProjectorChoice = {
  scope: object;
  model: ModelMetadata;
  pendingDownload?: PendingDownload;
};

// Merge local file state first. Persist and resume with the very same estimate
// shown on the card, without exposing an intermediate stale selection.
export function commitProjectorChoice(
  source: ModelMetadata,
  selected: ModelMetadata,
  persisted: ModelMetadata | undefined,
): ModelMetadata {
  const changed = shouldClearProjectorScopedMemoryFit(source, selected)
    || (persisted && shouldClearProjectorScopedMemoryFit(persisted, selected));
  const next = changed
    ? modelCatalogService.reestimateSelection(clearProjectorScopedMemoryFit(selected))
    : selected;
  if (persisted) registry.updateModel(next);
  return next;
}

export function useProjectorChoice(screen: string, variant?: string | null) {
  const scope = useMemo(() => ({ screen, variant }), [screen, variant]);
  const mounted = useRef<object | null>(null);
  const current = useRef<ProjectorChoice | null>(null);
  const [rendered, setRendered] = useState<ProjectorChoice | null>(null);
  const choice = rendered?.scope === scope ? rendered : null;

  useLayoutEffect(() => {
    mounted.current = scope;
    return () => {
      mounted.current = null;
      current.current = null;
    };
  }, [scope]);

  const open = useCallback((model: ModelMetadata, pendingDownload?: PendingDownload) => {
    if (mounted.current !== scope) return false;
    const next = { scope, model, pendingDownload };
    current.current = next;
    setRendered(next);
    return true;
  }, [scope]);

  // Two taps can reach the same handler before React commits the close.
  // Revoke this specific choice synchronously, even if the next one has the same files.
  const isCurrent = useCallback(() => choice !== null && current.current === choice, [choice]);
  const close = useCallback(() => {
    if (!isCurrent()) return;
    current.current = null;
    setRendered(null);
  }, [isCurrent]);

  return { choice, open, close, isCurrent };
}
