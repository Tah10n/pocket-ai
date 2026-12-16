import React, { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { Button, ButtonText } from '@/components/ui/button';
import { ScreenCard } from '@/components/ui/ScreenShell';
import { Text } from '@/components/ui/text';
import { hasActiveChatGenerationWork } from '@/services/ChatGenerationService';
import { documentIndexStore } from '@/services/DocumentIndexStore';
import { subscribeDocumentRetrievalStatus } from '@/services/DocumentRetrievalStatus';
import { DOCUMENT_RETRIEVAL_LIMITS } from '@/types/documentRetrieval';

type Usage = ReturnType<typeof documentIndexStore.getCacheUsage>;
type Notice = 'indexesBusy' | 'indexesChanged' | 'indexesFailed' | 'indexesCleared';

export function DocumentIndexCacheCard() {
  const { t } = useTranslation();
  const focus = useRef<symbol | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [usage, setUsage] = useState<Usage>();
  const [notice, setNotice] = useState<Notice>();
  const refresh = useCallback((message?: Notice) => {
    clearTimeout(timer.current);
    try {
      setUsage(documentIndexStore.getCacheUsage());
      setNotice(message);
    } catch {
      setUsage(undefined);
      setNotice('indexesFailed');
    }
  }, []);
  useFocusEffect(useCallback(() => {
    focus.current = Symbol();
    refresh();
    // Coalesce progress updates while a chat is still preparing a document.
    const unsubscribe = subscribeDocumentRetrievalStatus(() => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => refresh(), 350);
    });
    return () => {
      focus.current = null;
      clearTimeout(timer.current);
      unsubscribe();
    };
  }, [refresh]));

  const requestClear = () => {
    const session = focus.current;
    if (!session) return;
    if (hasActiveChatGenerationWork()) return refresh('indexesBusy');
    try {
      const pending = documentIndexStore.prepareCacheClear();
      if (!pending) return refresh('indexesBusy');
      if (pending.count !== usage?.count) return refresh('indexesChanged');
      Alert.alert(t('featureModels.clearIndexesTitle'), t('featureModels.clearIndexesBody'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.clear'), style: 'destructive', onPress: () => {
          if (focus.current !== session) return;
          if (hasActiveChatGenerationWork()) return refresh('indexesBusy');
          try {
            refresh(pending.clearIfUnchanged() ? 'indexesCleared' : 'indexesChanged');
          } catch { refresh('indexesFailed'); }
        } },
      ]);
    } catch { refresh('indexesFailed'); }
  };

  if (!usage?.hasData && !notice) return null;
  const limit = DOCUMENT_RETRIEVAL_LIMITS.documents;
  return (
    <ScreenCard className="gap-2" testID="feature-indexes">
      {usage ? (
        <Text textRole="sectionTitle" colorRole="primary">
          {t('featureModels.indexes', { saved: usage.count, limit })}
        </Text>
      ) : null}
      {notice ? (
        <Text accessibilityLiveRegion="polite" colorRole={notice === 'indexesCleared' ? 'success' : 'secondary'}>
          {t(`featureModels.${notice}`)}
        </Text>
      ) : null}
      {usage?.hasData ? (
        <>
          {!notice ? (
            <Text textRole="bodyMuted" colorRole="secondary">
              {t(usage.count >= limit ? 'featureModels.indexesFull' : 'featureModels.indexesHint')}
            </Text>
          ) : null}
          <Button action="secondary" testID="feature-clear-indexes" onPress={requestClear}>
            <ButtonText>{t('featureModels.clearIndexes')}</ButtonText>
          </Button>
        </>
      ) : null}
    </ScreenCard>
  );
}
