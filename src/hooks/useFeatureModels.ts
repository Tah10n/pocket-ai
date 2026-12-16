import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { getAuxiliarySelection, resolveModelForResourceEdit, selectAuxiliaryModel } from '../services/AuxiliaryModelService';
import {
  getFeatureModelInventory, rolesByFeature, type FeatureModelOption, type FeatureSelections, type ModelFeature,
} from '../services/FeatureModelInventory';
import { registry } from '../services/LocalStorageRegistry';
import { getModelDownloadManager } from '../services/ModelDownloadManager';
import { getSettings, subscribeSettings, type AuxiliaryModelRole } from '../services/SettingsStore';
import { TtsModelSetupService } from '../services/TtsModelSetupService';
import { useDownloadStore } from '../store/downloadStore';
import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { confirmModelDownloadNetwork } from '../utils/modelDownloadFlow';
import { getModelFileIdentity, getModelRoleEvidence } from '../utils/modelRoles';
import { useModelDownload } from './useModelDownload';
import { useModelRegistryRevision } from './useModelRegistryRevision';
import { isInstalledSearchModel } from './useChatSearchSetup';

function selectionKey(role: AuxiliaryModelRole) {
  const binding = getSettings().auxiliaryModels?.[role];
  const model = getAuxiliarySelection(role);
  return JSON.stringify([binding, model?.id, model && getModelFileIdentity(model)]);
}

export function useFeatureModels(feature: ModelFeature) {
  const { t } = useTranslation();
  const revision = useModelRegistryRevision();
  const [settings, setSettings] = useState(getSettings);
  useEffect(() => subscribeSettings(setSettings), []);
  const queue = useDownloadStore(state => state.queue);
  const { startDownload } = useModelDownload();
  const [setup] = useState(() => new TtsModelSetupService());
  const [setupId, setSetupId] = useState<string>();
  const setupState = useSyncExternalStore(setup.subscribe, setup.getState, setup.getState);
  const busy = ['checking', 'downloading_model', 'downloading_codec', 'selecting', 'cancelling'].includes(setupState.phase);
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      void setup.cancel().catch(() => undefined);
    };
  }, [setup]));

  const { models, selections, selectionKeys } = useMemo(() => {
    void revision;
    const selected: FeatureSelections = {};
    const keys: Partial<Record<AuxiliaryModelRole, string>> = {};
    for (const role of rolesByFeature[feature]) {
      const model = getAuxiliarySelection(role);
      const id = settings.auxiliaryModels?.[role]?.modelId ?? model?.id;
      if (id) selected[role] = { id, model };
      keys[role] = selectionKey(role);
    }
    return { models: registry.getModels(), selections: selected, selectionKeys: keys };
  }, [revision, settings, feature]);
  const inventory = useMemo(() => getFeatureModelInventory(feature, models, queue, selections),
    [feature, models, queue, selections]);

  const reportFailure = () => {
    if (focused.current) Alert.alert(t('models.actionFailedTitle'), t('resources.actionFailed'));
  };
  const current = (role: AuxiliaryModelRole) => focused.current && selectionKey(role) === selectionKeys[role];

  function choose(role: AuxiliaryModelRole, option?: FeatureModelOption): boolean {
    try {
      if (busy || !current(role)) return false;
      if (!option) {
        selectAuxiliaryModel(role, null);
        return true;
      }
      const model = option.installed;
      if (!option.complete || option.needsCheck || !model || option.role !== role) return false;
      const live = registry.getModel(model.id);
      if (!live || live.localPath !== model.localPath || getModelFileIdentity(live) !== getModelFileIdentity(model)
        || (role !== 'tts' && !isInstalledSearchModel(role, live))) {
        reportFailure();
        return false;
      }
      // Older files may predate role metadata. Only a matching pinned profile can supply it here.
      selectAuxiliaryModel(role, getModelRoleEvidence(live).some(entry => entry.role === role)
        ? live : { ...live, roleEvidence: option.source.roleEvidence });
      return true;
    } catch { reportFailure(); return false; }
  }

  function download(option: FeatureModelOption) {
    if (busy || option.conflict || option.queued || option.complete || option.needsCheck) return;
    const { source, voice, role } = option;
    confirmModelDownloadNetwork(t, () => {
      try {
        if (!current(role)) return;
        if (voice) {
          setSetupId(voice.id);
          void setup.startProfile(voice.id, () => focused.current).catch(() => {
            if (setup.getState().phase !== 'error' && setup.getState().phase !== 'cancelled') reportFailure();
          });
          return;
        }
        const desired = resolveModelForResourceEdit(source);
        // A notification permission check can yield. Recheck ownership before adding a queue item.
        startDownload(desired, undefined, () => {
          if (!focused.current) return false;
          try {
            const fresh = resolveModelForResourceEdit(source);
            if (!fresh.localPath && getModelFileIdentity(fresh) === getModelFileIdentity(desired)) return true;
          } catch { /* A different file or job now occupies this id. */ }
          reportFailure();
          return false;
        });
      } catch { reportFailure(); }
    });
  }

  function manageJob(model: ModelMetadata, action: 'pause' | 'resume' | 'cancel') {
    const run = () => {
      try {
        const state = useDownloadStore.getState();
        const live = state.queue.find(item => item.id === model.id);
        if (!focused.current || !live || getModelFileIdentity(live) !== getModelFileIdentity(model)
          || state.downloadOptionsByModelId[model.id]?.companionArtifactId) return;
        if (action === 'resume') {
          if (live.lifecycleStatus === LifecycleStatus.PAUSED || live.lifecycleStatus === LifecycleStatus.FAILED) {
            state.addToQueue(live, state.downloadOptionsByModelId[live.id]);
          }
          return;
        }
        const manager = getModelDownloadManager();
        void (action === 'pause' ? manager.pauseDownload(live.id) : manager.cancelDownload(live.id)).catch(reportFailure);
      } catch { reportFailure(); }
    };
    if (action === 'resume') confirmModelDownloadNetwork(t, run);
    else run();
  }

  return {
    ...inventory, selections, choose, download, manageJob, busy, setupId, setupState,
    cancelSetup: () => { void setup.cancel().catch(reportFailure); },
  };
}
