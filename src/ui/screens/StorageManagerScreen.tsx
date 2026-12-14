import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { HeaderBar } from '@/components/ui/HeaderBar';
import { ScreenBadge, ScreenCard, ScreenContent, ScreenRoot, ScreenSectionLabel, ScreenStack } from '@/components/ui/ScreenShell';
import { ScrollView } from '@/components/ui/scroll-view';
import { Text } from '@/components/ui/text';
import { confirmActiveModelUnload, confirmChatModelSwitch } from '../../hooks/useChatModelSwitchGuard';
import { hardwareListenerService, type HardwareStatus } from '../../services/HardwareListenerService';
import {
    clearActiveCache,
    clearChatHistory,
    cleanupQuarantinedModelFiles,
    getAppStorageMetrics,
    offloadModel,
    resetAppSettings,
    subscribeStorageFileChanges,
    type AppStorageMetrics,
} from '../../services/StorageManagerService';
import { getReportedErrorMessage, reportPrivacySafeError, toAppError } from '../../services/AppError';
import { formatDeviceBytes, getModelStoredArtifactsSizeBytes, normalizePositiveByteSize } from '../../utils/modelSize';
import { toTestIdSegment } from '../../utils/testIds';

type BusyAction = 'cache' | 'quarantine' | 'chat' | 'settings' | `offload:${string}` | `offload:${string}:reset` | null;
type MetricsLoadState = 'loading' | 'ready' | 'error';

function ActionCard({
    title,
    description,
    meta,
    busy,
    disabled,
    buttonLabel,
    buttonTestID,
    onPress,
}: {
    title: string;
    description: string;
    meta?: string;
    busy: boolean;
    disabled: boolean;
    buttonLabel: string;
    buttonTestID?: string;
    onPress: () => void;
}) {
    return (
        <ScreenCard variant="inset" padding="compact" className={busy ? 'opacity-70' : undefined}>
            <Box className="flex-row items-start justify-between gap-3">
                <Box className="min-w-0 flex-1">
                    <Text colorRole="primary" className="text-base font-semibold  ">
                        {title}
                    </Text>
                    <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                        {description}
                    </Text>
                    {meta ? (
                        <Text colorRole="tertiary" className="mt-2 text-xs font-semibold uppercase tracking-wide  ">
                            {meta}
                        </Text>
                    ) : null}
                </Box>
                <Button
                    action="softDestructive"
                    size="sm"
                    disabled={disabled}
                    testID={buttonTestID}
                    onPress={onPress}
                    className="shrink-0"
                >
                    <ButtonText>{buttonLabel}</ButtonText>
                </Button>
            </Box>
        </ScreenCard>
    );
}

export function StorageManagerScreen() {
    const { t, i18n } = useTranslation();
    const insets = useSafeAreaInsets();
    const router = useRouter();
    const [appMetrics, setAppMetrics] = useState<AppStorageMetrics | null>(null);
    const [metricsLoadState, setMetricsLoadState] = useState<MetricsLoadState>('loading');
    const [hardwareStatus, setHardwareStatus] = useState<HardwareStatus>(hardwareListenerService.getCurrentStatus());
    const [busyAction, setBusyAction] = useState<BusyAction>(null);
    const mountedRef = useRef(true);
    const metricsRequestIdRef = useRef(0);
    const backNavigationPendingRef = useRef(false);
    const handleBack = useCallback(() => {
        if (backNavigationPendingRef.current) {
            return;
        }

        backNavigationPendingRef.current = true;
        if (router.canGoBack()) {
            router.back();
            return;
        }

        router.replace('/(tabs)/models');
    }, [router]);

    const loadAppMetrics = useCallback(async () => {
        const requestId = metricsRequestIdRef.current + 1;
        metricsRequestIdRef.current = requestId;
        if (mountedRef.current) {
            setMetricsLoadState(current => current === 'ready' ? current : 'loading');
        }

        try {
            const next = await getAppStorageMetrics();
            if (mountedRef.current && metricsRequestIdRef.current === requestId) {
                setAppMetrics(next);
                setMetricsLoadState('ready');
            }
        } catch (error) {
            reportPrivacySafeError(
                'StorageManagerScreen.loadAppMetrics',
                error,
                'storage_metrics_load_failed',
            );
            if (mountedRef.current && metricsRequestIdRef.current === requestId) {
                setMetricsLoadState('error');
            }
        }
    }, []);

    const refreshAll = useCallback(async () => {
        await loadAppMetrics();
    }, [loadAppMetrics]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => hardwareListenerService.subscribe(setHardwareStatus), []);

    useFocusEffect(
        useCallback(() => {
            backNavigationPendingRef.current = false;
            const unsubscribe = subscribeStorageFileChanges(refreshAll);
            void refreshAll();

            return () => {
                metricsRequestIdRef.current += 1;
                unsubscribe();
            };
        }, [refreshAll]),
    );

    const runBusyAction = useCallback(async (
        key: Exclude<BusyAction, null>,
        action: () => Promise<void>,
        options?: { onError?: (error: unknown) => boolean },
    ) => {
        try {
            setBusyAction(key);
            await action();
        } catch (error: unknown) {
            if (!options?.onError?.(error)) {
                Alert.alert(
                    t('storageManager.actionFailedTitle'),
                    getReportedErrorMessage('StorageManagerScreen.runBusyAction', error, t),
                );
            }
        } finally {
            if (mountedRef.current) {
                setBusyAction(null);
            }
            await refreshAll();
        }
    }, [refreshAll, t]);

    const quarantineCount = appMetrics?.quarantinedModelFiles.count ?? 0;
    const quarantineBytes = appMetrics?.quarantinedModelFiles.bytes ?? 0;
    const formatBytes = (bytes: number) => formatDeviceBytes(bytes, i18n?.language, 'compact');
    const quarantineSizeLabel = formatBytes(quarantineBytes);

    const handleDeleteModel = useCallback((modelId: string, modelName: string) => {
        const remove = (preserveSettings: boolean) => {
            confirmChatModelSwitch(t, modelId, () => {
                const action: BusyAction = preserveSettings ? `offload:${modelId}` : `offload:${modelId}:reset`;
                void runBusyAction(action, () => offloadModel(modelId, { preserveSettings }));
            }, 'unload');
        };

        Alert.alert(
            t('storageManager.deleteModelTitle'),
            t('storageManager.deleteModelMessage', { model: modelName }),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('storageManager.deleteModelKeepSettings'),
                    onPress: () => remove(true),
                },
                {
                    text: t('storageManager.deleteModelResetSettings'),
                    style: 'destructive',
                    onPress: () => remove(false),
                },
            ],
        );
    }, [runBusyAction, t]);

    const handleCleanupQuarantinedModelFiles = useCallback(() => {
        if (quarantineCount <= 0) {
            return;
        }

        Alert.alert(
            t('storageManager.clearQuarantineTitle'),
            t('storageManager.clearQuarantineMessage', {
                count: quarantineCount,
                size: quarantineSizeLabel,
            }),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('storageManager.clearQuarantineAction'),
                    style: 'destructive',
                    onPress: () => {
                        void runBusyAction('quarantine', async () => {
                            await cleanupQuarantinedModelFiles();
                        });
                    },
                },
            ],
        );
    }, [quarantineCount, quarantineSizeLabel, runBusyAction, t]);

    const handleClearCache = useCallback(() => {
        Alert.alert(
            t('storageManager.clearCacheTitle'),
            t('storageManager.clearCacheMessage'),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('common.clear'),
                    style: 'destructive',
                    onPress: () => {
                        void runBusyAction('cache', async () => {
                            await clearActiveCache();
                        });
                    },
                },
            ],
        );
    }, [runBusyAction, t]);

    const handleClearChatHistory = useCallback(() => {
        function runClear(): void {
            void runBusyAction(
                'chat',
                async () => {
                    await clearChatHistory();
                },
                {
                    onError: (error) => {
                        if (toAppError(error).code !== 'chat_history_busy') {
                            return false;
                        }

                        Alert.alert(
                            t('storageManager.clearChatHistoryBusyTitle'),
                            t('storageManager.clearChatHistoryBusyMessage'),
                            [
                                { text: t('common.cancel'), style: 'cancel' },
                                {
                                    text: t('storageManager.retryClearChatHistory'),
                                    onPress: runClear,
                                },
                            ],
                        );
                        return true;
                    },
                },
            );
        }

        Alert.alert(
            t('storageManager.clearChatHistoryTitle'),
            t('storageManager.clearChatHistoryMessage'),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('common.clear'),
                    style: 'destructive',
                    onPress: runClear,
                },
            ],
        );
    }, [runBusyAction, t]);

    const handleResetSettings = useCallback(() => {
        Alert.alert(
            t('storageManager.resetSettingsTitle'),
            t('storageManager.resetSettingsMessage'),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('common.reset'),
                    style: 'destructive',
                    onPress: () => confirmActiveModelUnload(t, () => {
                        void runBusyAction('settings', async () => {
                            const next = await resetAppSettings();
                            await i18n.changeLanguage(next.language);
                        });
                    }),
                },
            ],
        );
    }, [i18n, runBusyAction, t]);

    const downloadedModels = appMetrics?.downloadedModels ?? [];
    const isInitialMetricsLoading = appMetrics === null && metricsLoadState === 'loading';
    const hasMetricsLoadError = appMetrics === null && metricsLoadState === 'error';
    const pendingMetricLabel = isInitialMetricsLoading ? t('common.loading') : t('common.unknown');

    return (
        <ScreenRoot>
            <HeaderBar
                title={t('storageManager.title')}
                subtitle={t('storageManager.subtitle')}
                onBack={handleBack}
                backAccessibilityLabel={t('chat.headerBackAccessibilityLabel')}
                backButtonTestID="storage-manager-back-button"
            />

            <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
                <ScreenContent
                    testID="storage-manager-content"
                    topSpacing="default"
                    style={{ paddingBottom: insets.bottom + 32 }}
                >
                    <ScreenStack gap="default">
                        {hardwareStatus.isLowMemory ? (
                            <ScreenCard tone="warning" padding="compact">
                                <Text colorRole="warning" className="text-base font-semibold  ">
                                    {t('storageManager.lowMemoryTitle')}
                                </Text>
                                <Text colorRole="warning" className="mt-2 text-sm leading-5  ">
                                    {t('storageManager.lowMemoryDescription')}
                                </Text>
                            </ScreenCard>
                        ) : null}

                        <ScreenCard padding="compact">
                            <ScreenSectionLabel>{t('storageManager.actionsTitle')}</ScreenSectionLabel>
                            <Text colorRole="secondary" className="mt-2 text-sm leading-5  ">
                                {t('storageManager.actionsDescription')}
                            </Text>
                            <ScreenStack className="mt-3" gap="compact">
                                <ActionCard
                                    title={t('storageManager.clearCacheTitle')}
                                    description={t('storageManager.clearCacheDescription')}
                                    meta={appMetrics ? formatBytes(appMetrics.cacheBytes) : pendingMetricLabel}
                                    busy={busyAction === 'cache'}
                                    disabled={busyAction !== null || appMetrics === null}
                                    buttonLabel={busyAction === 'cache' ? t('common.loading') : t('common.clear')}
                                    buttonTestID="storage-manager-clear-cache"
                                    onPress={handleClearCache}
                                />
                                <ActionCard
                                    title={t('storageManager.clearQuarantineTitle')}
                                    description={t('storageManager.clearQuarantineDescription')}
                                    meta={appMetrics
                                        ? t('storageManager.clearQuarantineMeta', {
                                            count: quarantineCount,
                                            size: quarantineSizeLabel,
                                        })
                                        : pendingMetricLabel}
                                    busy={busyAction === 'quarantine'}
                                    disabled={busyAction !== null || quarantineCount <= 0}
                                    buttonLabel={busyAction === 'quarantine'
                                        ? t('common.loading')
                                        : t('storageManager.clearQuarantineAction')}
                                    buttonTestID="storage-manager-cleanup-quarantine"
                                    onPress={handleCleanupQuarantinedModelFiles}
                                />
                                <ActionCard
                                    title={t('storageManager.clearChatHistoryTitle')}
                                    description={t('storageManager.clearChatHistoryDescription')}
                                    meta={appMetrics ? formatBytes(appMetrics.chatHistoryBytes) : pendingMetricLabel}
                                    busy={busyAction === 'chat'}
                                    disabled={busyAction !== null || appMetrics === null}
                                    buttonLabel={busyAction === 'chat' ? t('common.loading') : t('common.clear')}
                                    buttonTestID="storage-manager-clear-chat"
                                    onPress={handleClearChatHistory}
                                />
                                <ActionCard
                                    title={t('storageManager.resetSettingsTitle')}
                                    description={t('storageManager.resetSettingsDescription')}
                                    busy={busyAction === 'settings'}
                                    disabled={busyAction !== null}
                                    buttonLabel={busyAction === 'settings' ? t('common.loading') : t('common.reset')}
                                    buttonTestID="storage-manager-reset-settings"
                                    onPress={handleResetSettings}
                                />
                            </ScreenStack>
                        </ScreenCard>

                        <ScreenCard padding="compact">
                            <ScreenSectionLabel>
                                {appMetrics
                                    ? t('storageManager.downloadedModelsTitle', { count: downloadedModels.length })
                                    : t('storageManager.downloadedModelsLoadingTitle')}
                            </ScreenSectionLabel>
                            <Text colorRole="secondary" className="mt-2 text-sm leading-5  ">
                                {t('storageManager.downloadedModelsDescription')}
                            </Text>

                            <ScreenStack className="mt-3" gap="compact">
                                {appMetrics === null ? (
                                    <ScreenCard variant="inset" padding="compact" className="items-center">
                                        <Text colorRole="tertiary"
                                            testID="storage-manager-metrics-status"
                                            className="text-center text-sm leading-5  "
                                        >
                                            {hasMetricsLoadError
                                                ? t('storageManager.metricsLoadError')
                                                : t('storageManager.metricsLoading')}
                                        </Text>
                                        {hasMetricsLoadError ? (
                                            <Button
                                                size="sm"
                                                testID="storage-manager-retry-metrics"
                                                onPress={() => {
                                                    void refreshAll();
                                                }}
                                                className="mt-3"
                                            >
                                                <ButtonText>{t('common.retry')}</ButtonText>
                                            </Button>
                                        ) : null}
                                    </ScreenCard>
                                ) : downloadedModels.length === 0 ? (
                                    <ScreenCard variant="inset" padding="compact" className="items-center">
                                        <Text colorRole="primary" className="text-center text-base font-semibold  ">
                                            {t('storageManager.emptyModelsTitle')}
                                        </Text>
                                        <Text colorRole="tertiary" className="mt-2 text-center text-sm leading-5  ">
                                            {t('storageManager.emptyModelsDescription')}
                                        </Text>
                                    </ScreenCard>
                                ) : downloadedModels.map((model) => {
                                    const actionKey: BusyAction = `offload:${model.id}`;
                                    const isActive = appMetrics?.activeModelId === model.id;
                                    const filesSize = normalizePositiveByteSize(model.size) === null
                                        ? t('models.sizeUnknown')
                                        : formatDeviceBytes(getModelStoredArtifactsSizeBytes(model, { partialsMeasured: true }), i18n?.language);
                                    return (
                                        <ScreenCard key={model.id} variant="inset" padding="compact">
                                            <Box className="flex-row items-start justify-between gap-3">
                                                <Box className="min-w-0 flex-1">
                                                    <Text colorRole="primary" className="text-base font-semibold  ">
                                                        {model.name}
                                                    </Text>
                                                    <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                                                        {model.author} • {filesSize}
                                                    </Text>
                                                    {isActive ? (
                                                        <ScreenBadge tone="accent" size="micro" className="mt-3 self-start">
                                                            {t('storageManager.activeModelBadge')}
                                                        </ScreenBadge>
                                                    ) : null}
                                                </Box>
                                                <Button
                                                    action="softDestructive"
                                                    size="sm"
                                                    disabled={busyAction !== null}
                                                    onPress={() => handleDeleteModel(model.id, model.name)}
                                                    testID={`storage-manager-delete-model-${toTestIdSegment(model.id)}`}
                                                    className="shrink-0"
                                                >
                                                    <ButtonText>{busyAction === actionKey ? t('common.loading') : t('common.delete')}</ButtonText>
                                                </Button>
                                            </Box>
                                        </ScreenCard>
                                    );
                                })}
                            </ScreenStack>
                        </ScreenCard>
                    </ScreenStack>
                </ScreenContent>
            </ScrollView>
        </ScreenRoot>
    );
}
