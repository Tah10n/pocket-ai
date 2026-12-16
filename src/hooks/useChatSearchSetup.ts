import { useCallback, useEffect, useRef } from 'react';
import { getVerifiedRetrievalProfile, type RetrievalProfileRole } from '../services/DocumentRetrievalProfiles';
import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { hasMatchingDownloadReceipt } from '../utils/modelArtifacts';
import { isValidLocalFileName } from '../utils/safeFilePath';

/** UI eligibility only. The search runtime still checks the file and memory before loading. */
export function isInstalledSearchModel(role: RetrievalProfileRole, model?: ModelMetadata) {
  const profile = getVerifiedRetrievalProfile(role, model?.sha256);
  return Boolean(model && profile && model.size === profile.modelBytes
    && (model.lifecycleStatus === LifecycleStatus.DOWNLOADED || model.lifecycleStatus === LifecycleStatus.ACTIVE)
    && isValidLocalFileName(model.localPath)
    && hasMatchingDownloadReceipt(model.downloadIntegrity, profile.modelSha256, profile.modelBytes));
}

// Only the originating, still-mounted chat may change its mode. No conversation ID,
// draft content or callback is passed through the URL or persisted by navigation.
type SearchSetup = { key: string; current: () => boolean; enable: () => boolean };
let pending: SearchSetup | undefined;
let nextKey = 0;

export function getChatSearchSetup(key?: string) {
  return pending?.key === key ? pending : undefined;
}

export function useChatSearchSetup(owner: string, focused: boolean, canEnable: () => boolean, enable: () => boolean) {
  const latest = useRef({ owner, canEnable, enable });
  latest.current = { owner, canEnable, enable };
  const request = useRef<SearchSetup | undefined>(undefined);
  const clear = useCallback(() => {
    if (pending === request.current) pending = undefined;
    request.current = undefined;
  }, []);
  useEffect(() => clear, [clear, owner]);
  useEffect(() => { if (focused) clear(); }, [clear, focused]);

  return () => {
    const key = String(++nextKey);
    const current = () => pending?.key === key && latest.current.owner === owner && latest.current.canEnable();
    request.current = {
      key,
      current,
      enable: () => {
        if (!current() || !latest.current.enable()) return false;
        clear();
        return true;
      },
    };
    pending = request.current;
    return key;
  };
}
