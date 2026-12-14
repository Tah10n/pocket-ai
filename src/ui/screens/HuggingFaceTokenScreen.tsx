import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { HeaderBar } from '@/components/ui/HeaderBar';
import { ScreenCard, ScreenRoot, ScreenStack, ScreenTextField } from '@/components/ui/ScreenShell';
import { KeyboardAwareForm } from '@/components/ui/KeyboardAwareForm';
import { Text } from '@/components/ui/text';
import { huggingFaceTokenService } from '../../services/HuggingFaceTokenService';
import { getReportedErrorMessage } from '../../services/AppError';
import { HUGGING_FACE_TOKEN_SETTINGS_URL } from '../../services/ModelCatalogService';

export function HuggingFaceTokenScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const [tokenDraft, setTokenDraft] = useState('');
  const [hasToken, setHasToken] = useState(() => huggingFaceTokenService.getCachedState().hasToken);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);

  useEffect(() => {
    return huggingFaceTokenService.subscribe((state) => {
      setHasToken(state.hasToken);
    });
  }, []);

  useEffect(() => {
    void huggingFaceTokenService.refreshState().then((state) => {
      setHasToken(state.hasToken);
    });
  }, []);

  const handleSave = useCallback(async () => {
    const trimmed = tokenDraft.trim();
    if (!trimmed) {
      return;
    }

    try {
      setBusy('save');
      await huggingFaceTokenService.saveToken(trimmed);
      setTokenDraft('');
    } catch (error) {
      Alert.alert(
        t('models.actionFailedTitle'),
        getReportedErrorMessage('HuggingFaceTokenScreen.handleSave', error, t),
      );
    } finally {
      setBusy(null);
    }
  }, [t, tokenDraft]);

  const handleClear = useCallback(async () => {
    try {
      setBusy('clear');
      await huggingFaceTokenService.clearToken();
      setTokenDraft('');
    } catch (error) {
      Alert.alert(
        t('models.actionFailedTitle'),
        getReportedErrorMessage('HuggingFaceTokenScreen.handleClear', error, t),
      );
    } finally {
      setBusy(null);
    }
  }, [t]);

  const handleOpenTokenSettings = useCallback(async () => {
    try {
      await Linking.openURL(HUGGING_FACE_TOKEN_SETTINGS_URL);
    } catch (error) {
      Alert.alert(
        t('models.actionFailedTitle'),
        getReportedErrorMessage('HuggingFaceTokenScreen.handleOpenTokenSettings', error, t),
      );
    }
  }, [t]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/settings');
  }, [router]);

  return (
    <ScreenRoot avoidKeyboard>
      <KeyboardAwareForm
        testID="hugging-face-token"
        header={(
          <HeaderBar
            title={t('settings.huggingFaceToken')}
            subtitle={t('settings.huggingFaceTokenScreenDescription')}
            onBack={handleBack}
            backAccessibilityLabel={t('chat.headerBackAccessibilityLabel')}
          />
        )}
        actions={(
          <Box className="flex-row gap-3">
            <Button className="flex-1" onPress={() => { void handleSave(); }} disabled={busy !== null || tokenDraft.trim().length === 0}>
              <ButtonText>{busy === 'save' ? t('common.loading') : t('common.save')}</ButtonText>
            </Button>
            <Button action="secondary" className="flex-1" onPress={() => { void handleClear(); }} disabled={busy !== null || !hasToken}>
              <ButtonText>{busy === 'clear' ? t('common.loading') : t('common.clear')}</ButtonText>
            </Button>
          </Box>
        )}
        details={(
          <ScreenStack className="mt-5 pb-2" gap="loose">
            <ScreenCard padding="large">
              <Text colorRole="primary" className="text-sm font-semibold  ">
                {hasToken
                  ? t('settings.huggingFaceTokenConfigured')
                  : t('settings.huggingFaceTokenMissing')}
              </Text>
              <Text colorRole="tertiary" className="mt-2 text-sm leading-6  ">
                {t('settings.huggingFaceTokenHelper')}
              </Text>
            </ScreenCard>

            <ScreenCard tone="accent" padding="large">
              <Text colorRole="primary" className="text-sm font-semibold  ">
                {t('settings.huggingFaceTokenEducationTitle')}
              </Text>
              <Text colorRole="tertiary" className="mt-2 text-sm leading-6  ">
                {t('settings.huggingFaceTokenEducationBody')}
              </Text>
              <Text colorRole="tertiary" className="mt-2 text-sm leading-6  ">
                {t('settings.huggingFaceTokenRecommendation')}
              </Text>
              <Text colorRole="accent" className="mt-4 text-sm  ">
                {t('settings.huggingFaceTokenGetTokenHelper')}
              </Text>
              <Button action="secondary" className="mt-4 self-start" onPress={() => { void handleOpenTokenSettings(); }}>
                <ButtonText>
                  {t('settings.huggingFaceTokenGetToken')}
                </ButtonText>
              </Button>
            </ScreenCard>
          </ScreenStack>
        )}
      >
        <ScreenTextField
          testID="hugging-face-token-input"
          accessibilityLabel={t('settings.huggingFaceTokenInputLabel')}
          label={t('settings.huggingFaceTokenInputLabel')}
          size="prominent"
          value={tokenDraft}
          onChangeText={setTokenDraft}
          placeholder={t('settings.huggingFaceTokenInputPlaceholder')}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
      </KeyboardAwareForm>
    </ScreenRoot>
  );
}
