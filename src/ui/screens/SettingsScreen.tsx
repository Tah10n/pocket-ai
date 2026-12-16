import React, { useCallback, useEffect, useState } from 'react';
import { Alert, type ScrollView as NativeScrollView } from 'react-native';
import { useIsFocused, useNavigation, type ParamListBase } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { HeaderBar } from '@/components/ui/HeaderBar';
import { MaterialSymbols } from '@/components/ui/MaterialSymbols';
import {
    ScreenCard,
    ScreenContent,
    ScreenIconTile,
    ScreenPressableCard,
    ScreenRoot,
    ScreenSectionLabel,
    ScreenSegmentedControl,
    ScreenStack,
} from '@/components/ui/ScreenShell';
import { ScrollView } from '@/components/ui/scroll-view';
import { Text } from '@/components/ui/text';
import { confirmActiveModelUnload } from '../../hooks/useChatModelSwitchGuard';
import { useDeviceMetrics } from '../../hooks/useDeviceMetrics';
import { useTabListInsets } from '../../hooks/useTabBarContentInset';
import { useLLMEngine } from '../../hooks/useLLMEngine';
import { useTheme } from '../../providers/ThemeProvider';
import { ThemeStyleSelector } from '../../design-system/components/ThemeStyleSelector';
import { getThemeMetadata } from '../../design-system/themes/registry';
import { huggingFaceTokenService } from '../../services/HuggingFaceTokenService';
import { llmEngineService } from '../../services/LLMEngineService';
import { getErrorMessage } from '../../services/AppError';
import { getAppStorageMetrics, subscribeStorageFileChanges, type AppStorageMetrics } from '../../services/StorageManagerService';
import { getSettings, subscribeSettings, updateSettings } from '../../services/SettingsStore';
import { formatDeviceBytes, getModelStoredArtifactsSizeBytes } from '../../utils/modelSize';
import { getModelDisplayTitle, getShortModelLabel } from '../../utils/modelLabel';
import { screenLayoutMetrics, semanticColorTokens, withAlpha, type ThemeTone } from '../../utils/themeTokens';

function clampPercentage(value: number) {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Math.max(0, Math.min(100, value));
}

const visualThemeMetadata = getThemeMetadata();

function formatPercent(value: number) {
    return `${Math.round(clampPercentage(value))}%`;
}

function SettingsNavCard({
    title,
    description,
    iconName,
    iconTone = 'accent',
    iconClassName,
    trailingText,
    testID,
    onPress,
}: {
    title: string;
    description: string;
    iconName: React.ComponentProps<typeof MaterialSymbols>['name'];
    iconTone?: ThemeTone;
    iconClassName?: string;
    trailingText?: string;
    testID?: string;
    onPress: () => void;
}) {
    return (
        <ScreenPressableCard
            testID={testID}
            onPress={onPress}
            padding="compact"
            accessibilityLabel={trailingText ? `${title}, ${trailingText}` : title}
            accessibilityHint={description}
        >
            <Box className="flex-row items-center gap-3">
                <ScreenIconTile iconName={iconName} tone={iconTone} iconClassName={iconClassName} />

                <Box className="min-w-0 flex-1">
                    <Box className="flex-row flex-wrap items-center justify-between gap-x-2">
                        <Text textRole="sectionTitle">{title}</Text>
                        {trailingText ? (
                            <Text textRole="action" colorRole="accent">{trailingText}</Text>
                        ) : null}
                    </Box>
                    <Text textRole="bodyMuted" className="mt-1">{description}</Text>
                </Box>
                <MaterialSymbols colorRole="tertiary" name="chevron-right" size="lg" />
            </Box>
        </ScreenPressableCard>
    );
}

function ResourceValue({ label, value, testID }: { label: string; value: string; testID: string }) {
    return (
        <Box testID={testID} className="mt-1 flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <Text colorRole="secondary" className="text-sm">{label}</Text>
            <Text colorRole="primary" className="text-base font-bold">{value}</Text>
        </Box>
    );
}

function UsageMeter({
    label,
    value,
    percentage,
    fillColor,
    trackBackground,
    labelColor,
    valueColor,
    testID,
}: {
    label: string;
    value: string;
    percentage: number;
    fillColor: string;
    trackBackground: string;
    labelColor: string;
    valueColor: string;
    testID: string;
}) {
    return (
        <Box className="gap-2">
            <Box className="flex-row items-center justify-between gap-3">
                <Text className="flex-1 text-xs font-semibold leading-4" style={{ color: labelColor }}>
                    {label}
                </Text>
                <Text className="text-xs font-semibold leading-4 text-right" style={{ color: valueColor }}>
                    {value}
                </Text>
            </Box>
            <Box className="h-2.5 overflow-hidden rounded-full" style={{ backgroundColor: trackBackground }}>
                <Box
                    testID={testID}
                    className="h-full rounded-full"
                    style={{
                        width: `${clampPercentage(percentage)}%`,
                        backgroundColor: fillColor,
                    }}
                />
            </Box>
        </Box>
    );
}

function LayeredUsageMeter({
    rows,
    basePercentage,
    baseFillColor,
    overlayPercentage,
    overlayFillColor,
    trackBackground,
    labelColor,
    valueColor,
    trackTestID,
    baseTestID,
    overlayTestID,
}: {
    rows: {
        label: string;
        value: string;
        color: string;
    }[];
    basePercentage: number;
    baseFillColor: string;
    overlayPercentage: number;
    overlayFillColor: string;
    trackBackground: string;
    labelColor: string;
    valueColor: string;
    trackTestID: string;
    baseTestID: string;
    overlayTestID: string;
}) {
    return (
        <Box className="gap-2">
            <ScreenStack gap="compact">
                {rows.map((row) => (
                    <Box key={`${row.label}-${row.value}`} className="flex-row items-center justify-between gap-3">
                        <Box className="flex-1 flex-row items-center gap-2">
                            <Box className="h-2 w-2 rounded-full" style={{ backgroundColor: row.color }} />
                            <Text className="flex-1 text-xs font-semibold leading-4" style={{ color: labelColor }}>
                                {row.label}
                            </Text>
                        </Box>
                        <Text className="text-xs font-semibold leading-4 text-right" style={{ color: valueColor }}>
                            {row.value}
                        </Text>
                    </Box>
                ))}
            </ScreenStack>
            <Box testID={trackTestID} className="h-2.5 overflow-hidden rounded-full" style={{ backgroundColor: trackBackground }}>
                <Box
                    testID={baseTestID}
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                        width: `${clampPercentage(basePercentage)}%`,
                        backgroundColor: baseFillColor,
                    }}
                />
                <Box
                    testID={overlayTestID}
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                        width: `${clampPercentage(overlayPercentage)}%`,
                        backgroundColor: overlayFillColor,
                    }}
                />
            </Box>
        </Box>
    );
}

const SettingsScreenContent = () => {
    const { t, i18n } = useTranslation();
    const router = useRouter();
    const isFocused = useIsFocused();
    const navigation = useNavigation<BottomTabNavigationProp<ParamListBase>>();
    const scrollRef = React.useRef<NativeScrollView>(null);
    const { state: engineState, isReady: isEngineReady } = useLLMEngine();
    const loadedModelId = isEngineReady ? engineState.activeModelId ?? undefined : undefined;
    const { metrics, refresh } = useDeviceMetrics({ enabled: isFocused, refreshIntervalMs: 5000, loadedModelId });
    // A tab press is a shortcut to the meters. Back from a nested page keeps its place.
    useEffect(() => navigation.addListener('tabPress', event => {
        if (event.defaultPrevented) return;
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        // Entering this tab already samples on focus. A second tap refreshes now.
        if (isFocused) void refresh();
    }), [navigation, isFocused, refresh]);
    const { mode, themeId, resolvedMode, setTheme, setThemeId, colors } = useTheme();
    const { paddingTop: headerInset, paddingBottom, marginBottom } = useTabListInsets();
    const [settings, setSettings] = useState(() => getSettings());
    const [appStorageMetrics, setAppStorageMetrics] = useState<AppStorageMetrics | null>(null);
    const [hasHuggingFaceToken, setHasHuggingFaceToken] = useState(() => huggingFaceTokenService.getCachedState().hasToken);

    const isDark = resolvedMode === 'dark';
    const trackBackground = isDark ? withAlpha(semanticColorTokens.outline[700], 0.9) : semanticColorTokens.outline[200];
    const memoryAccent = colors.primary;
    const memoryAccentSoft = isDark ? semanticColorTokens.primary[300] : semanticColorTokens.primary[400];
    const storageAccent = colors.success;
    const storageAccentSoft = isDark ? semanticColorTokens.success[300] : semanticColorTokens.success[400];

    useEffect(() => subscribeSettings(setSettings), []);

    useEffect(() => {
        return huggingFaceTokenService.subscribe((state) => {
            setHasHuggingFaceToken(state.hasToken);
        });
    }, []);

    useEffect(() => {
        if (!isFocused) return;
        let requestId = 0;
        const loadAppStorageMetrics = async () => {
            const current = ++requestId;
            const nextMetrics = await getAppStorageMetrics().catch(() => null);
            if (current === requestId) {
                setAppStorageMetrics(nextMetrics);
            }
        };

        const unsubscribe = subscribeStorageFileChanges(loadAppStorageMetrics);
        void loadAppStorageMetrics();
        return () => {
            requestId += 1;
            unsubscribe();
        };
    }, [isFocused, loadedModelId]);

    const handleLanguagePress = () => {
        const nextLang = settings.language === 'en' ? 'ru' : 'en';
        updateSettings({ language: nextLang });
        i18n.changeLanguage(nextLang);
    };

    const handlePresetsPress = () => {
        router.push('/presets');
    };

    const handleStorageManagerPress = () => {
        router.push('/storage');
    };

    const handleLegalPress = () => {
        router.push('/legal');
    };

    const handleHuggingFaceTokenPress = () => {
        router.push('/huggingface-token');
    };

    const handlePerformancePress = () => {
        router.push('/performance');
    };

    const unloadActiveModel = async () => {
        try {
            await llmEngineService.unload();
        } catch (error) {
            Alert.alert(t('common.actionFailed'), getErrorMessage(error, t));
        } finally {
            await refresh();
        }
    };

    const ramTotalBytes = metrics?.ram.totalBytes ?? 0;
    const ramAvailableBytes = metrics?.ram.availableBytes;
    const isSystemRamSource = metrics?.ram.source === 'system'
        && Number.isFinite(ramTotalBytes) && ramTotalBytes > 0
        && typeof ramAvailableBytes === 'number' && ramAvailableBytes >= 0 && ramAvailableBytes <= ramTotalBytes;
    // Keep both sides of the meter on the OS definition of available RAM.
    // Raw usage includes reclaimable cache, and the model budget reserves extra headroom.
    const ramUsedBytes = isSystemRamSource ? ramTotalBytes - ramAvailableBytes : 0;
    const ramUsedPercentage = ramTotalBytes > 0 ? (ramUsedBytes / ramTotalBytes) * 100 : 0;
    const ramAppUsedBytes = metrics?.ram.appUsedBytes ?? 0;
    const ramAppUsedPercentage = ramTotalBytes > 0 ? (ramAppUsedBytes / ramTotalBytes) * 100 : 0;

    const storageTotalBytes = metrics?.storage.totalBytes ?? 0;
    const storageFreeBytes = metrics?.storage.freeBytes;
    const hasStorageUsage = Number.isFinite(storageTotalBytes) && storageTotalBytes > 0
        && typeof storageFreeBytes === 'number' && storageFreeBytes >= 0 && storageFreeBytes <= storageTotalBytes;
    const storageUsedBytes = hasStorageUsage ? storageTotalBytes - storageFreeBytes : 0;
    const storageUsedPercentage = hasStorageUsage ? (storageUsedBytes / storageTotalBytes) * 100 : 0;
    const appFilesBytes = appStorageMetrics?.appFilesBytes ?? 0;
    const appStoragePercentage = storageTotalBytes > 0 ? (appFilesBytes / storageTotalBytes) * 100 : 0;
    const canForceUnloadModel = isEngineReady && Boolean(engineState.activeModelId)
        && !engineState.auxiliaryOperation && engineState.autotuneOwnerModelId === undefined;
    const modelUsage = isEngineReady && engineState.activeModelId
        ? llmEngineService.getActiveModelUsage(engineState.activeModelId)
        : null;
    const modelRamBytes = modelUsage?.estimatedRamBytes ?? modelUsage?.ramIncreaseBytes;
    const growthLabel = modelUsage?.ramIncreasePhase === 'firstToken'
        ? 'settings.modelMemoryFirstReply'
        : 'settings.modelMemoryIncrease';
    const modelRamLabel = modelUsage?.estimatedRamBytes || !modelUsage?.ramIncreaseBytes
        ? 'settings.modelMemoryEstimate'
        : growthLabel;
    // Keep the loaded file visible until storage has measured this model.
    // A snapshot from a previous load must not add the wrong companion files.
    const storedModel = modelUsage?.fileBytes && appStorageMetrics?.activeModelId === engineState.activeModelId
        ? appStorageMetrics?.downloadedModels.find(model =>
            model.id === engineState.activeModelId && model.size === modelUsage.fileBytes)
        : undefined;
    const modelFilesBytes = storedModel
        ? getModelStoredArtifactsSizeBytes(storedModel, { partialsMeasured: true })
        : modelUsage?.fileBytes;
    const activeModelTitle = modelUsage && engineState.activeModelId
        ? getModelDisplayTitle({ id: getShortModelLabel(engineState.activeModelId), name: storedModel?.name })
        : null;
    const formatSystemCapacity = (bytes: number) => formatDeviceBytes(bytes, i18n?.language);
    const ramAppUsageSummary = ramAppUsedBytes > 0 ? formatSystemCapacity(ramAppUsedBytes) : '—';
    const ramPrimaryValue = isSystemRamSource ? formatSystemCapacity(ramUsedBytes) : ramAppUsageSummary;
    const ramPrimaryLabel = isSystemRamSource
        ? t('settings.memoryInUseOf', { total: formatSystemCapacity(ramTotalBytes) })
        : t('settings.memoryAppUsage');
    const ramAsideLabel = isSystemRamSource
        ? t('settings.available')
        : t('settings.deviceTotal');
    const ramAsideValue = ramTotalBytes > 0 ? formatSystemCapacity(isSystemRamSource ? ramAvailableBytes : ramTotalBytes) : '—';
    const ramSystemUsageSummary = formatPercent(ramUsedPercentage);
    const ramUsedTrackPercentage = clampPercentage(ramUsedPercentage);
    const ramAppTrackPercentage = Math.min(clampPercentage(ramAppUsedPercentage), ramUsedTrackPercentage);
    const storageSystemUsageSummary = hasStorageUsage ? formatPercent(storageUsedPercentage) : '—';
    const storageAppUsageSummary = appStorageMetrics ? formatDeviceBytes(appFilesBytes, i18n?.language, 'compact') : '—';
    const storageUsedTrackPercentage = clampPercentage(storageUsedPercentage);
    const storageAppTrackPercentage = Math.min(clampPercentage(appStoragePercentage), storageUsedTrackPercentage);

    const handleCellularDownloadsChange = useCallback((nextMode: string) => {
        updateSettings({ allowCellularDownloads: nextMode === 'cellular' });
    }, []);

    const handleAdvancedInferenceControlsChange = useCallback((nextMode: string) => {
        updateSettings({ showAdvancedInferenceControls: nextMode === 'on' });
    }, []);

    const cellularDownloadOptions = [
        { key: 'wifi', label: t('settings.cellularDownloadsWifiOnly') },
        { key: 'cellular', label: t('settings.cellularDownloadsWifiAndCellular') },
    ];

    const advancedInferenceControlOptions = [
        { key: 'off', label: t('settings.advancedInferenceControlsOff') },
        { key: 'on', label: t('settings.advancedInferenceControlsOn') },
    ];

    const themeOptions = [
        { key: 'light', label: t('settings.themeLight'), testID: 'settings-theme-mode-light' },
        { key: 'system', label: t('settings.themeSystem'), testID: 'settings-theme-mode-system' },
        { key: 'dark', label: t('settings.themeDark'), testID: 'settings-theme-mode-dark' },
    ];

    return (
        <>
            <HeaderBar
                testID="settings-header"
                title={`${t('settings.title')}`}
                onBack={undefined}
                backAccessibilityLabel={t('chat.headerBackAccessibilityLabel')}
                backButtonTestID="settings-back-button"
                showBrand
                brandIconName="settings"
            />

            <ScrollView
                ref={scrollRef}
                testID="settings-scroll"
                className="flex-1"
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{
                    paddingTop: headerInset,
                    paddingBottom,
                }}
                style={{ marginBottom }}
            >
                <ScreenContent
                    testID="settings-screen-content"
                    respectFloatingHeader={false}
                    className="pt-3"
                    style={{ paddingBottom: screenLayoutMetrics.contentBottomInset }}
                >
                    <ScreenStack gap="default">
                        <Box>
                            <Box className="flex-row flex-wrap items-center justify-between gap-2">
                                <ScreenSectionLabel>{t('settings.resources')}</ScreenSectionLabel>
                                {activeModelTitle ? (
                                    <Text
                                        testID="settings-resource-model"
                                        numberOfLines={1}
                                        ellipsizeMode="middle"
                                        colorRole="accent"
                                        className="min-w-0 shrink text-sm font-semibold"
                                    >
                                        {activeModelTitle}
                                    </Text>
                                ) : null}
                            </Box>
                            <ScreenStack className="mt-2" gap="compact">
                                <ScreenCard padding="compact">
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="memory" tone="accent" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.memoryTitle')}
                                            </Text>
                                            {modelUsage ? (
                                                <ResourceValue
                                                    testID="settings-model-memory"
                                                    label={t(modelRamLabel)}
                                                    value={modelRamBytes ? `≈ ${formatSystemCapacity(modelRamBytes)}` : '—'}
                                                />
                                            ) : (
                                                <Text colorRole="tertiary" className="mt-1 text-sm leading-5">
                                                    {t(isSystemRamSource ? 'settings.memoryDescription' : 'settings.memoryDescriptionFallback')}
                                                </Text>
                                            )}
                                        </Box>
                                    </Box>

                                    <Box className="mt-2 flex-row flex-wrap items-start justify-between gap-2">
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-2xl font-extrabold tracking-tight  ">
                                                {ramPrimaryValue}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-0.5 text-xs leading-4  ">
                                                {ramPrimaryLabel}
                                            </Text>
                                        </Box>

                                        <ScreenCard
                                            padding="none"
                                            className="self-start shrink-0 px-3 py-2.5"
                                        >
                                            <Text colorRole="tertiary" className="text-2xs font-semibold uppercase tracking-wide  ">
                                                {ramAsideLabel}
                                            </Text>
                                            <Text colorRole="accent" className="mt-1 text-sm font-extrabold ">
                                                {ramAsideValue}
                                            </Text>
                                        </ScreenCard>
                                    </Box>

                                    <ScreenStack className="mt-2" gap="compact">
                                        {isSystemRamSource ? (
                                            <LayeredUsageMeter
                                                rows={[
                                                    {
                                                        label: t('settings.systemUsage'),
                                                        value: ramSystemUsageSummary,
                                                        color: memoryAccent,
                                                    },
                                                    {
                                                        label: t('settings.appMemory'),
                                                        value: ramAppUsageSummary,
                                                        color: memoryAccentSoft,
                                                    },
                                                ]}
                                                basePercentage={ramUsedTrackPercentage}
                                                baseFillColor={memoryAccent}
                                                overlayPercentage={ramAppTrackPercentage}
                                                overlayFillColor={memoryAccentSoft}
                                                trackBackground={trackBackground}
                                                labelColor={colors.textSecondary}
                                                valueColor={colors.text}
                                                trackTestID="settings-memory-track"
                                                baseTestID="settings-memory-used-fill"
                                                overlayTestID="settings-memory-app-fill"
                                            />
                                        ) : (
                                            <UsageMeter
                                                label={t('settings.appMemory')}
                                                value={ramAppUsageSummary}
                                                percentage={ramAppUsedPercentage}
                                                fillColor={memoryAccentSoft}
                                                trackBackground={trackBackground}
                                                labelColor={colors.textSecondary}
                                                valueColor={colors.text}
                                                testID="settings-memory-app-fill"
                                            />
                                        )}
                                        {modelUsage?.estimatedRamBytes && modelUsage.ramIncreaseBytes ? (
                                            <Box testID="settings-app-memory-growth" className="flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                                                <Text colorRole="secondary" className="text-xs leading-4">{t(growthLabel)}</Text>
                                                <Text colorRole="secondary" className="text-xs font-semibold leading-4">
                                                    +{formatSystemCapacity(modelUsage.ramIncreaseBytes)}
                                                </Text>
                                            </Box>
                                        ) : null}
                                    </ScreenStack>

                                    {canForceUnloadModel ? (
                                        <Box className="mt-3">
                                            <Button
                                                onPress={() => confirmActiveModelUnload(t, unloadActiveModel)}
                                                accessibilityLabel={t('settings.forceUnloadModel')}
                                                accessibilityRole="button"
                                                action="softDestructive"
                                                size="sm"
                                                className="max-w-full self-start"
                                            >
                                                <MaterialSymbols colorRole="danger" name="close" size="lg" className="" />
                                                <ButtonText className="shrink">{t('settings.forceUnloadModel')}</ButtonText>
                                            </Button>
                                        </Box>
                                    ) : null}
                                </ScreenCard>

                                <ScreenCard padding="compact">
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="storage" tone="success" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.storageTitle')}
                                            </Text>
                                            {modelFilesBytes ? (
                                                <ResourceValue
                                                    testID="settings-model-file"
                                                    label={t(modelFilesBytes === modelUsage?.fileBytes
                                                        ? 'settings.activeModelFile' : 'settings.activeModelFiles')}
                                                    value={formatSystemCapacity(modelFilesBytes)}
                                                />
                                            ) : (
                                                <Text colorRole="tertiary" className="mt-1 text-sm leading-5">
                                                    {t('settings.storageDescription')}
                                                </Text>
                                            )}
                                        </Box>
                                    </Box>

                                    <Box className="mt-2 flex-row flex-wrap items-start justify-between gap-2">
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-2xl font-extrabold tracking-tight  ">
                                                {hasStorageUsage ? formatSystemCapacity(storageUsedBytes) : '—'}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-0.5 text-xs leading-4  ">
                                                {storageTotalBytes > 0
                                                    ? t('settings.storageUsedOf', { total: formatSystemCapacity(storageTotalBytes) })
                                                    : t('settings.used')}
                                            </Text>
                                        </Box>

                                        <ScreenCard
                                            padding="none"
                                            className="self-start shrink-0 px-3 py-2.5"
                                        >
                                            <Text colorRole="tertiary" className="text-2xs font-semibold uppercase tracking-wide  ">
                                                {t('settings.free')}
                                            </Text>
                                            <Text colorRole="success" className="mt-1 text-sm font-extrabold  ">
                                                {hasStorageUsage ? formatSystemCapacity(storageFreeBytes) : '—'}
                                            </Text>
                                        </ScreenCard>
                                    </Box>

                                    <Box className="mt-2">
                                        <LayeredUsageMeter
                                            rows={[
                                                {
                                                    label: t('settings.systemUsage'),
                                                    value: storageSystemUsageSummary,
                                                    color: storageAccent,
                                                },
                                                {
                                                    label: t('settings.appFilesUsage'),
                                                    value: storageAppUsageSummary,
                                                    color: storageAccentSoft,
                                                },
                                            ]}
                                            basePercentage={storageUsedTrackPercentage}
                                            baseFillColor={storageAccent}
                                            overlayPercentage={storageAppTrackPercentage}
                                            overlayFillColor={storageAccentSoft}
                                            trackBackground={trackBackground}
                                            labelColor={colors.textSecondary}
                                            valueColor={colors.text}
                                            trackTestID="settings-storage-track"
                                            baseTestID="settings-storage-used-fill"
                                            overlayTestID="settings-storage-app-fill"
                                        />
                                    </Box>
                                    <Button
                                        testID="settings-open-storage"
                                        onPress={handleStorageManagerPress}
                                        accessibilityLabel={t('settings.storageManager')}
                                        accessibilityHint={t('settings.storageManagerDescription')}
                                        action="secondary"
                                        size="sm"
                                        className="mt-3 max-w-full self-start"
                                    >
                                        <ButtonText className="shrink">{t('settings.storageManager')}</ButtonText>
                                        <MaterialSymbols colorRole="secondary" name="chevron-right" size="lg" />
                                    </Button>
                                </ScreenCard>
                            </ScreenStack>
                        </Box>

                        <Box>
                            <ScreenSectionLabel>{t('settings.chatFeatures')}</ScreenSectionLabel>
                            <ScreenStack className="mt-2" gap="compact">
                                <SettingsNavCard
                                    testID="settings-document-search"
                                    title={t('chat.retrieval.title')}
                                    description={t('featureModels.searchSettings')}
                                    iconName="search"
                                    iconTone="info"
                                    onPress={() => router.push('/document-search')}
                                />
                                <SettingsNavCard
                                    testID="settings-speech"
                                    title={t('tts.title')}
                                    description={t('featureModels.speechSettings')}
                                    iconName="volume-up"
                                    onPress={() => router.push('/speech')}
                                />
                            </ScreenStack>
                        </Box>

                        <Box>
                            <ScreenSectionLabel>{t('settings.appearance')}</ScreenSectionLabel>
                            <ScreenStack className="mt-2" gap="compact">
                                <ScreenCard padding="compact">
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="palette" tone="info" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.themeMode')}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                                                {t('settings.themeDescription')}
                                            </Text>
                                        </Box>
                                    </Box>

                                    <ScreenSegmentedControl
                                        className="mt-4"
                                        testID="settings-theme-mode-control"
                                        activeKey={mode}
                                        onChange={(nextMode) => setTheme(nextMode as typeof mode)}
                                        options={themeOptions}
                                    />
                                </ScreenCard>

                                <ScreenCard
                                    padding="compact"
                                    testID="settings-visual-style-container"
                                >
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="auto-awesome" tone="accent" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.themeStyle')}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                                                {t('settings.themeStyleDescription')}
                                            </Text>
                                        </Box>
                                    </Box>

                                    <ThemeStyleSelector
                                        themes={visualThemeMetadata}
                                        activeThemeId={themeId}
                                        onChange={setThemeId}
                                    />
                                </ScreenCard>

                                <SettingsNavCard
                                    title={t('settings.language')}
                                    description={t('settings.languageDescription')}
                                    iconName="language"
                                    iconTone="accent"
                                    trailingText={settings.language === 'en' ? t('settings.languageEnglish') : t('settings.languageRussian')}
                                    onPress={handleLanguagePress}
                                />
                            </ScreenStack>
                        </Box>

                        <Box>
                            <ScreenSectionLabel>{t('settings.systemConfiguration')}</ScreenSectionLabel>
                            <ScreenStack className="mt-2" gap="compact">
                                <ScreenCard padding="compact">
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="cell-tower" tone="info" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.cellularDownloads')}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                                                {t('settings.cellularDownloadsDescription')}
                                            </Text>
                                        </Box>
                                    </Box>

                                    <ScreenSegmentedControl
                                        className="mt-4"
                                        activeKey={settings.allowCellularDownloads ? 'cellular' : 'wifi'}
                                        onChange={handleCellularDownloadsChange}
                                        options={cellularDownloadOptions}
                                    />
                                </ScreenCard>
                                <ScreenCard padding="compact">
                                    <Box className="flex-row items-start gap-3">
                                        <ScreenIconTile iconName="model-training" tone="accent" />
                                        <Box className="min-w-0 flex-1">
                                            <Text colorRole="primary" className="text-base font-semibold  ">
                                                {t('settings.advancedInferenceControls')}
                                            </Text>
                                            <Text colorRole="tertiary" className="mt-1 text-sm leading-5  ">
                                                {t('settings.advancedInferenceControlsDescription')}
                                            </Text>
                                        </Box>
                                    </Box>

                                    <ScreenSegmentedControl
                                        className="mt-4"
                                        activeKey={settings.showAdvancedInferenceControls ? 'on' : 'off'}
                                        onChange={handleAdvancedInferenceControlsChange}
                                        options={advancedInferenceControlOptions}
                                    />
                                </ScreenCard>
                                <SettingsNavCard
                                    title={t('settings.presets')}
                                    description={t('settings.presetsDescription')}
                                    iconName="tune"
                                    iconTone="warning"
                                    onPress={handlePresetsPress}
                                />
                                <SettingsNavCard
                                    title={t('settings.huggingFaceToken')}
                                    description={t('settings.huggingFaceTokenDescription')}
                                    iconName="key"
                                    iconTone="accent"
                                    trailingText={hasHuggingFaceToken
                                        ? t('settings.huggingFaceTokenConfigured')
                                        : t('settings.huggingFaceTokenMissing')}
                                    onPress={handleHuggingFaceTokenPress}
                                />
                                <SettingsNavCard
                                    title={t('settings.privacyDisclosures')}
                                    description={t('settings.privacyDisclosuresDescription')}
                                    iconName="security"
                                    iconTone="accent"
                                    onPress={handleLegalPress}
                                />
                                {typeof __DEV__ !== 'undefined' && __DEV__ ? (
                                    <SettingsNavCard
                                        title={t('settings.performance')}
                                        description={t('settings.performanceDescription')}
                                        iconName="speed"
                                        iconTone="info"
                                        onPress={handlePerformancePress}
                                    />
                                ) : null}
                            </ScreenStack>
                        </Box>
                    </ScreenStack>
                </ScreenContent>
            </ScrollView>
        </>
    );
};

export const SettingsScreen = () => (
    <ScreenRoot>
        <SettingsScreenContent />
    </ScreenRoot>
);
