import React, { useState } from 'react';
import { Modal, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box } from './box';
import { Text } from './text';
import { Button, ButtonText } from './button';
import { ScrollView } from './scroll-view';
import { Pressable } from './pressable';
import { MaterialSymbols } from './MaterialSymbols';
import { ReplyActivity } from './ReplyActivity';
import { ScreenCard, ScreenIconButton, ScreenModalOverlay, ScreenSheet } from './ScreenShell';
import { AppError, getErrorMessage } from '../../services/AppError';
import { isComparisonVariantSelectable, type ChatComparison } from '../../hooks/useChatComparison';

export function ChatComparisonPanel({ comparison, question, onStop, onChoose, onClose }: {
  comparison: ChatComparison;
  question?: string;
  onStop: (index: 0 | 1) => void;
  onChoose: (index: 0 | 1) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const [details, setDetails] = useState(false);
  const [fullQuestion, setFullQuestion] = useState(false);
  const truncate = Boolean(question && (question.length > 96 || question.includes('\n')));
  const emptyFailure = !comparison.running && Boolean(comparison.errorCode)
    && comparison.variants.every(variant => variant.state === 'error' && !variant.errorCode && !variant.content.trim());
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <ScreenModalOverlay>
        <Pressable accessible={false} className="flex-1" onPress={onClose} />
        <ScreenSheet testID="chat-comparison-panel" style={{ maxHeight: height * 0.88 }}>
          <Box className="flex-row items-center justify-between gap-3 pb-3">
            <Text colorRole="primary" className="flex-1 text-xl font-semibold" accessibilityRole="header">
              {t('comparison.title')}
            </Text>
            <ScreenIconButton iconName="close" testID="chat-comparison-close"
              accessibilityLabel={t('common.close')} onPress={onClose} />
          </Box>
          <ScrollView testID="chat-comparison-scroll" style={{ flexShrink: 1 }}>
            <Box className="gap-3 pb-2">
              {question && truncate ? (
                <Pressable testID="chat-comparison-question" className="flex-row items-center gap-2"
                  accessibilityRole="button" accessibilityState={{ expanded: fullQuestion }}
                  onPress={() => setFullQuestion(value => !value)}>
                  <Text colorRole="primary" className="flex-1 font-medium"
                    numberOfLines={fullQuestion ? undefined : 2}>{question}</Text>
                  <MaterialSymbols name={fullQuestion ? 'expand-less' : 'expand-more'} colorRole="secondary" />
                </Pressable>
              ) : question ? (
                <Text testID="chat-comparison-question" colorRole="primary" className="font-medium">{question}</Text>
              ) : null}
              {comparison.errorCode ? <Text colorRole="danger" accessibilityLiveRegion="polite">
                {emptyFailure && comparison.errorCode === 'model_memory_insufficient'
                  ? t('comparison.insufficientMemory')
                  : getErrorMessage(new AppError(comparison.errorCode, comparison.errorCode), t)}
              </Text> : <Text colorRole="secondary">{t('comparison.description')}</Text>}
              {!emptyFailure && comparison.variants.map((variant, offset) => {
                const index = offset === 0 ? 0 : 1;
                const terminal = ['completed', 'cancelled', 'error'].includes(variant.state);
                const format = variant.generation.output?.mode;
                // Both format results arrive after slot completion and context restoration.
                const awaitingResult = comparison.running && variant.state === 'completed';
                const validation = variant.structuredOutput?.status
                  ?? (awaitingResult ? 'pending' : 'unavailable');
                const waiting = comparison.running && !terminal && variant.state !== 'cancelling'
                  && !variant.errorCode && !comparison.errorCode && !/\S/.test(variant.content);
                return (
                  <ScreenCard key={index} variant="inset" className="gap-3" testID={`chat-comparison-${index}`}>
                    <Box className="flex-row flex-wrap items-center justify-between gap-2">
                      <Text colorRole="primary" className="font-semibold">{t('comparison.variant', { number: index + 1 })}</Text>
                      <Text colorRole="secondary" className="text-sm" accessibilityLiveRegion="polite"
                        testID={`chat-comparison-status-${index}`}>{t(`comparison.states.${variant.state}`)}</Text>
                    </Box>
                    {variant.errorCode ? (
                      <Text colorRole="danger" accessibilityLiveRegion="polite" testID={`chat-comparison-error-${index}`}>
                        {getErrorMessage(new AppError(variant.errorCode, variant.errorCode), t)}
                      </Text>
                    ) : null}
                    {waiting ? (
                      <ReplyActivity testID={`chat-comparison-waiting-${index}`} label={t('comparison.waiting')} />
                    ) : variant.content ? (
                      <Text colorRole="primary" selectable testID={`chat-comparison-content-${index}`}>
                        {variant.content}
                      </Text>
                    ) : null}
                    {format && format !== 'text' ? (
                      <Text colorRole="secondary" className="text-sm" accessibilityLiveRegion="polite">
                        {terminal
                          ? t(`comparison.validation.${validation}`)
                          : t('structuredOutput.activeFormat', { format: t(`advancedGeneration.choices.${format}`) })}
                      </Text>
                    ) : null}
                    {!terminal && comparison.running ? (
                      <Button action="secondary" testID={`chat-comparison-stop-${index}`}
                        accessibilityLabel={t('comparison.stopVariant', { number: index + 1 })}
                        disabled={variant.state === 'cancelling'} onPress={() => onStop(index)}>
                        <ButtonText>{t('comparison.stop')}</ButtonText>
                      </Button>
                    ) : (
                      <Button testID={`chat-comparison-choose-${index}`}
                        accessibilityLabel={t('comparison.chooseVariant', { number: index + 1 })}
                        disabled={comparison.running || Boolean(comparison.errorCode) || !isComparisonVariantSelectable(variant)}
                        onPress={() => onChoose(index)}>
                        <ButtonText>{t('comparison.choose')}</ButtonText>
                      </Button>
                    )}
                  </ScreenCard>
                );
              })}
              {emptyFailure ? (
                <Button testID="chat-comparison-back" onPress={onClose}>
                  <ButtonText>{t('comparison.backToChat')}</ButtonText>
                </Button>
              ) : (
                <Pressable testID="chat-comparison-details" accessibilityRole="button"
                  className="min-h-12 flex-row items-center justify-between gap-3"
                  accessibilityState={{ expanded: details }} onPress={() => setDetails(value => !value)}>
                  <Text colorRole="secondary" className="flex-1">{t('comparison.details')}</Text>
                  <MaterialSymbols name={details ? 'expand-less' : 'expand-more'} colorRole="secondary" />
                </Pressable>
              )}
              {details && !emptyFailure ? <Box className="gap-2" testID="chat-comparison-settings">
                <Text colorRole="secondary">{t('comparison.limits')}</Text>
                {comparison.variants.map(({ generation }, index) => (
                  <Text key={index} colorRole="secondary">
                    {t('comparison.variant', { number: index + 1 })} · {t('comparison.parameters', {
                      temperature: generation.temperature, seed: generation.seed,
                    })}
                  </Text>
                ))}
              </Box> : null}
            </Box>
          </ScrollView>
        </ScreenSheet>
      </ScreenModalOverlay>
    </Modal>
  );
}
