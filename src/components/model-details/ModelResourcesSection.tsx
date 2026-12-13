import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box } from '../ui/box';
import { Text } from '../ui/text';
import { Button, ButtonText } from '../ui/button';
import { Input, InputField } from '../ui/input';
import { ScreenCard } from '../ui/ScreenShell';
import type { ModelArtifactKind, ModelMetadata } from '../../types/models';
import { LifecycleStatus } from '../../types/models';
import { normalizeSha256Digest } from '../../utils/sha256';
import { MODEL_ROLES, getModelFileIdentity, getModelRoleEvidence } from '../../utils/modelRoles';
import { getModelDiscovery } from '../../utils/modelDiscovery';
import {
  bindManagedCompanion, getManagedCompanionArtifacts, getSelectedManagedCompanions,
  getManagedCompanionDiskPlan, getCompanionBindingIdentity, getCompanionSourceIdentity,
} from '../../utils/modelArtifacts';
import { ModelLoraControls } from './ModelLoraControls';
import { registry } from '../../services/LocalStorageRegistry';
import { getModelDownloadManager } from '../../services/ModelDownloadManager';
import { getSettings, subscribeSettings, type AuxiliaryModelRole } from '../../services/SettingsStore';
import { AuxiliaryModelError, checkAuxiliaryModel, getAuxiliarySelection, selectAuxiliaryModel, resolveModelForResourceEdit } from '../../services/AuxiliaryModelService';
import { useDownloadStore } from '../../store/downloadStore';
import { ttsService } from '../../services/TtsService';
import { TtsError } from '../../types/tts';

export function ModelResourcesSection({ model }: { model: ModelMetadata }) {
  const { chat, roles } = getModelDiscovery(model);
  const speech = roles.has('tts');
  const codec = speech ? getSelectedManagedCompanions(model).find(artifact => artifact.kind === 'tts_codec') : undefined;
  // A successful file check applies to this pair only. Queue progress does not change the binding.
  const key = JSON.stringify([getCompanionBindingIdentity(model), chat, speech,
    codec && getCompanionSourceIdentity(codec), codec?.localPath, codec?.installState === 'installed', speech && model.localPath]);
  return <ModelResourceControls key={key} model={model} canChat={chat} canBindCodec={speech} />;
}

function ModelResourceControls({ model, canChat, canBindCodec }: {
  model: ModelMetadata; canChat: boolean; canBindCodec: boolean;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(getSettings);
  const [messageKey, setMessageKey] = useState<string>();
  const [editingCodec, setEditingCodec] = useState(false);
  const [checkingAuxiliary, setChecking] = useState(false);
  const [loraBusy, setLoraBusy] = useState(false);
  const [checkingTtsFiles, setCheckingTtsFiles] = useState(false);
  const ttsFileCheck = useRef(false);
  const checking = checkingAuxiliary || loraBusy || checkingTtsFiles;
  const [url, setUrl] = useState('');
  const [sha256, setSha256] = useState('');
  const [size, setSize] = useState('');
  const abort = useRef<AbortController | null>(null);
  const queued = useDownloadStore((state) => state.queue.find((entry) => entry.id === model.id));
  useEffect(() => {
    const unsubscribeSettings = subscribeSettings(setSettings);
    const unsubscribeModels = registry.subscribeModels(() => setSettings(getSettings()));
    return () => { unsubscribeSettings(); unsubscribeModels(); };
  }, []);
  useEffect(() => () => abort.current?.abort(), []);
  const evidence = getModelRoleEvidence(model);
  const resourceRoles = (['embedding', 'reranker', 'tts'] as const).filter(role => evidence.some(entry => entry.role === role));
  const bindingKind = (kind: ModelArtifactKind) => {
    if (kind === 'tts_codec' && canBindCodec) return kind;
    if ((kind === 'lora_adapter' || kind === 'speculative_draft') && canChat) return kind;
    return null;
  };
  const artifacts = getManagedCompanionArtifacts(queued ?? model);
  const queueBusy = queued && !['paused', 'failed'].includes(queued.lifecycleStatus);
  const companionQueued = queued && artifacts.some((artifact) => ['queued', 'downloading', 'verifying', 'paused', 'failed'].includes(artifact.installState));
  const compatible = { ...model, artifacts: model.artifacts?.filter(artifact => bindingKind(artifact.kind)) };
  const diskPlan = getManagedCompanionDiskPlan(compatible);
  const selectedFiles = getSelectedManagedCompanions(compatible);
  const selectedIds = new Set(selectedFiles.map(artifact => artifact.id));
  const baseReady = Boolean(model.localPath) && [LifecycleStatus.DOWNLOADED, LifecycleStatus.ACTIVE].includes(model.lifecycleStatus);
  const voiceReady = baseReady && selectedFiles.some(artifact =>
    artifact.kind === 'tts_codec' && artifact.installState === 'installed' && artifact.localPath);
  const compactVoice = !canChat && voiceReady && !settings.showAdvancedInferenceControls;
  const needsFileRepair = messageKey === 'tts.errors.integrity_failed' || messageKey === 'tts.errors.files_missing';

  const runAction = async (action: () => unknown | Promise<unknown>) => {
    try { await action(); setMessageKey(undefined); }
    catch { setMessageKey('resources.actionFailed'); }
  };
  const check = async (role: AuxiliaryModelRole) => {
    const controller = new AbortController();
    abort.current = controller;
    setChecking(true);
    setMessageKey('resources.checking');
    try {
      await checkAuxiliaryModel(role, { signal: controller.signal });
      setMessageKey('resources.checkPassed');
    } catch (error) {
      setMessageKey(`resources.errors.${error instanceof AuxiliaryModelError ? error.code : 'native_failed'}`);
    } finally { abort.current = null; setChecking(false); }
  };
  const checkTtsFiles = async () => {
    ttsFileCheck.current = true;
    setCheckingTtsFiles(true);
    setMessageKey('tts.phases.checking');
    try { await ttsService.checkFiles(); setMessageKey('tts.filesChecked'); }
    // File validation reports a TtsError. Resource contention can reject before that check.
    catch (error) { setMessageKey('tts.errors.' + (error instanceof TtsError ? error.code : 'busy')); }
    finally { ttsFileCheck.current = false; setCheckingTtsFiles(false); }
  };
  useEffect(() => () => {
    if (ttsFileCheck.current) void ttsService.cancelAndClear().catch(() => undefined); // Service persists cleanup errors.
  }, []);
  const bind = (kind: 'tts_codec' | 'lora_adapter') => runAction(() => {
    if (!size || !Number.isFinite(Number(size)) || Number(size) <= 0) throw new Error('invalid_size');
    const latest = resolveModelForResourceEdit(model);
    registry.updateModel(bindManagedCompanion(latest, {
      kind, downloadUrl: url.trim(), ...(size ? { sizeBytes: Number(size) } : {}),
      ...(sha256.trim() ? { sha256: sha256.trim() } : {}),
    }));
    setUrl(''); setSha256(''); setSize('');
  });

  return (
    <ScreenCard testID="model-resources-section" className="gap-3">
      <Text colorRole="primary" className="text-lg font-semibold">{t('resources.title')}</Text>
      {canChat || settings.showAdvancedInferenceControls || !resourceRoles.length ? <>
        <Text colorRole="secondary">{t('resources.separation')}</Text>
        {evidence.length ? evidence.map((entry, index) => (
          <Text colorRole="primary" key={`${entry.role}-${entry.source}-${index}`}>
            {t(`resources.roles.${entry.role}`)} · {t(`resources.sources.${entry.source}`)} · {t(`resources.confidence.${entry.confidence}`)}
          </Text>
        )) : <Text colorRole="primary">{t('resources.unknown')}</Text>}
      </> : null}
      {resourceRoles.map((role) => {
        const resolvedSelection = getAuxiliarySelection(role);
        const selected = resolvedSelection?.id === model.id
          && getModelFileIdentity(resolvedSelection) === getModelFileIdentity(model);
        const verified = model.roleValidation?.some((entry) => entry.role === role
          && entry.fileIdentity === getModelFileIdentity(model) && entry.runtimeVersion === '0.13.0-rc.3');
        const showLoadStatus = role !== 'tts' || settings.showAdvancedInferenceControls;
        return <Box key={role} className="gap-2">
          <Text colorRole="primary" className="font-semibold">
            {t(role === 'tts' ? 'resources.roles.tts' : `featureModels.${role}Title`)}
          </Text>
          <Text colorRole="primary">
            {t(selected ? 'resources.selected' : 'resources.notSelected')}
            {showLoadStatus ? ` · ${t(baseReady ? 'resources.filesReady' : 'resources.filesMissing')} · ${t(verified ? 'resources.loadVerified' : 'resources.loadUnverified')}` : null}
          </Text>
          {role === 'tts' ? (
            !needsFileRepair ? <Text colorRole="primary">
              {t(!baseReady ? 'resources.filesMissing' : voiceReady ? 'resources.profileReady' : 'resources.profileMissing')}
            </Text> : null
          ) : <Text colorRole="secondary">{t('resources.checkLoadHint')}</Text>}
          <Box className="flex-row flex-wrap gap-2">
            <Button size="sm" action="secondary" disabled={checking || Boolean(queued)} onPress={() => void runAction(() => selectAuxiliaryModel(role, selected ? null : model))}>
              <ButtonText>{t(selected ? 'resources.unselect' : 'resources.select')}</ButtonText>
            </Button>
            {role !== 'tts' ? <Button size="sm" disabled={!selected || !baseReady || checking || Boolean(queued)} onPress={() => void check(role)} testID={`resource-check-${role}`}>
              <ButtonText>{t('resources.checkLoad')}</ButtonText>
            </Button> : null}
            {role === 'tts' ? <Button size="sm" disabled={!selected || !voiceReady || checking || Boolean(queued)}
              testID="resource-check-tts-files" onPress={() => void checkTtsFiles()}><ButtonText>{t('tts.checkFiles')}</ButtonText></Button> : null}
          </Box>
        </Box>;
      })}
      {checkingAuxiliary ? <Button action="secondary" onPress={() => abort.current?.abort()}><ButtonText>{t('resources.cancelCheck')}</ButtonText></Button> : null}
      {checkingTtsFiles ? <Button action="secondary" onPress={() => void ttsService.cancelAndClear().catch(() => setMessageKey('tts.errors.storage_failed'))}><ButtonText>{t('tts.stop')}</ButtonText></Button> : null}
      {messageKey ? <Text colorRole="primary" accessibilityLiveRegion="polite">{t(messageKey)}</Text> : null}
      {canBindCodec && !messageKey ? <Text colorRole="secondary">{t('resources.futureFunctions')}</Text> : null}
      {canChat ? (
        <ModelLoraControls model={model}
          disabled={checking || Boolean(queued)} onBusyChange={setLoraBusy} />
      ) : null}
      {canChat || canBindCodec || artifacts.length > 0 ? <>
        <Text colorRole="primary" className="font-semibold">{t('resources.companions')}</Text>
        {canChat && canBindCodec ? <Text colorRole="secondary">{t('resources.companionScope')}</Text> : null}
        {(canChat || canBindCodec) && diskPlan.selectedDownloadBytes !== 0 ? (
          <Text colorRole="primary">{t('resources.downloadBytes', { bytes: diskPlan.selectedDownloadBytes ?? t('resources.unknownSize') })}</Text>
        ) : null}
      </> : null}
      {artifacts.map((artifact) => {
        const kind = bindingKind(artifact.kind);
        const installedCodec = kind === 'tts_codec' && artifact.installState === 'installed' && artifact.localPath;
        const canPrepare = kind && (!installedCodec || (needsFileRepair && selectedIds.has(artifact.id)));
        return <Box key={artifact.id} className="gap-2 rounded-xl border border-outline-200 p-3">
          <Text colorRole="primary">{artifact.remoteFileName}</Text>
          <Text colorRole="primary">{t(`resources.kinds.${artifact.kind}`)} · {t(`resources.states.${artifact.installState}`)} · {t(selectedIds.has(artifact.id) ? 'resources.selected' : 'resources.notSelected')}</Text>
          <Text colorRole="primary">{t(artifact.integrity?.kind === 'sha256' && normalizeSha256Digest(artifact.sha256)
            && normalizeSha256Digest(artifact.integrity.sha256) === normalizeSha256Digest(artifact.sha256) ? 'resources.hashVerified' : 'resources.hashUnverified')}</Text>
          <Box className="flex-row flex-wrap gap-2">
            {kind && !selectedIds.has(artifact.id) ? <Button size="sm" action="secondary" disabled={Boolean(queued) || checking} onPress={() => void runAction(() => {
              registry.updateModel(bindManagedCompanion(resolveModelForResourceEdit(model), {
                kind, downloadUrl: artifact.downloadUrl,
                sizeBytes: artifact.sizeBytes, sha256: artifact.sha256,
              }));
            })}><ButtonText>{t('resources.select')}</ButtonText></Button> : null}
            {canPrepare ? <Button size="sm" disabled={!model.localPath || checking || Boolean(queueBusy) || !selectedIds.has(artifact.id)} onPress={() => void runAction(() => getModelDownloadManager().prepareCompanion(model, artifact.id))}>
              <ButtonText>{t('resources.prepareRetry')}</ButtonText>
            </Button> : null}
            <Button size="sm" action="secondary" disabled={Boolean(queued) || checking} onPress={() => void runAction(() => getModelDownloadManager().removeCompanion(model.id, artifact.id))}>
              <ButtonText>{t('common.delete')}</ButtonText>
            </Button>
          </Box>
        </Box>;
      })}
      {companionQueued ? <Box className="flex-row gap-2">
        <Button size="sm" action="secondary" onPress={() => void runAction(() => getModelDownloadManager().pauseDownload(model.id))}><ButtonText>{t('resources.pause')}</ButtonText></Button>
        <Button size="sm" action="secondary" onPress={() => void runAction(() => getModelDownloadManager().cancelDownload(model.id))}><ButtonText>{t('models.cancel')}</ButtonText></Button>
      </Box> : null}
      {compactVoice ? (
        <Button action="secondary" size="sm" testID="resource-toggle-codec-form"
          accessibilityState={{ expanded: editingCodec }} onPress={() => setEditingCodec(open => !open)}>
          <ButtonText>{t(editingCodec ? 'resources.hideCodecForm' : 'resources.changeCodec')}</ButtonText>
        </Button>
      ) : null}
      {canChat || (canBindCodec && (!compactVoice || editingCodec)) ? <>
        <Text colorRole="secondary">{t('resources.bindDescription')}</Text>
        <Input><InputField value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('resources.url')} placeholder={t('resources.url')} /></Input>
        <Input><InputField value={size} onChangeText={setSize} keyboardType="numeric" accessibilityLabel={t('resources.size')} placeholder={t('resources.size')} /></Input>
        <Input><InputField value={sha256} onChangeText={setSha256} autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('resources.sha')} placeholder={t('resources.sha')} /></Input>
        <Box className="flex-row flex-wrap gap-2">
          {canBindCodec ? <Button size="sm" action="secondary" disabled={!url || !size || checking || Boolean(queued)} onPress={() => void bind('tts_codec')}><ButtonText>{t('resources.bindCodec')}</ButtonText></Button> : null}
          {canChat ? <Button size="sm" action="secondary" disabled={!url || !size || checking || Boolean(queued)} onPress={() => void bind('lora_adapter')}><ButtonText>{t('resources.bindLora')}</ButtonText></Button> : null}
        </Box>
      </> : null}
      {settings.showAdvancedInferenceControls ? <Box className="gap-2">
        <Text colorRole="primary">{t('resources.manualDescription')}</Text>
        <Box className="flex-row flex-wrap gap-2">{MODEL_ROLES.map((role) => <Button key={role} size="sm" action="secondary" disabled={Boolean(queued) || checking} onPress={() => void runAction(() => {
          const current = resolveModelForResourceEdit(model);
          registry.updateModel({ ...current, roleEvidence: [...(current.roleEvidence ?? []), { role, source: 'manual', confidence: 'inferred' }] });
        })}><ButtonText>{t(`resources.roles.${role}`)}</ButtonText></Button>)}</Box>
      </Box> : null}
    </ScreenCard>
  );
}
