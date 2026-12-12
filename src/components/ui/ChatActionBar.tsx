import React from 'react';
import { useTranslation } from 'react-i18next';
import { Box } from './box';
import { MaterialSymbols, type MaterialSymbolName } from './MaterialSymbols';
import { Pressable } from './pressable';
import { Text } from './text';

export type ChatActionPanel = 'tools' | 'documents' | 'comparison' | null;

function Action({ icon, label, accessibilityLabel, testID, onPress, expanded, active, disabled }: {
  icon: MaterialSymbolName;
  label: string;
  accessibilityLabel: string;
  testID: string;
  onPress: () => void;
  expanded?: boolean;
  active?: boolean;
  disabled?: boolean;
}) {
  const tone = disabled ? 'tertiary' : expanded || active ? 'accent' : 'secondary';
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded, disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress}
      className={`min-h-14 min-w-0 flex-1 items-center justify-center rounded-xl py-1 active:bg-background-100 ${expanded ? 'bg-primary-50' : ''}`}>
      <MaterialSymbols name={icon} size="md" colorRole={tone} />
      <Text textRole="caption" colorRole={tone} className="text-center">{label}</Text>
    </Pressable>
  );
}

export function ChatActionBar({ panel, toolsEnabled, documentMode, compareDisabled, speechDisabled,
  onCompare, onSpeak, onTools, onDocuments }: {
  panel: ChatActionPanel;
  toolsEnabled: boolean;
  documentMode: string;
  compareDisabled: boolean;
  speechDisabled: boolean;
  onCompare: () => void;
  onSpeak: () => void;
  onTools: () => void;
  onDocuments: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Box className="mx-3 my-1 flex-row items-stretch gap-1">
      <Action icon="compare-arrows" label={t('chat.actions.compare')} accessibilityLabel={t('comparison.title')}
        testID="chat-compare-two-answers" onPress={onCompare} disabled={compareDisabled} />
      <Action icon="volume-up" label={t('chat.actions.speech')} accessibilityLabel={t('tts.title')}
        testID="chat-speech-preview" onPress={onSpeak} disabled={speechDisabled} />
      <Action icon={toolsEnabled ? 'check-circle' : 'build'} label={t('chat.actions.tools')}
        accessibilityLabel={`${t('chat.tools.title')}, ${t(toolsEnabled ? 'chat.tools.on' : 'chat.tools.off')}`}
        testID="chat-tools-expand" onPress={onTools} active={toolsEnabled} expanded={panel === 'tools'} />
      <Action icon="find-in-page" label={t('chat.actions.documents')}
        accessibilityLabel={`${t('chat.retrieval.title')}, ${t(`chat.retrieval.modes.${documentMode}`)}`}
        testID="chat-retrieval-expand" onPress={onDocuments} active={documentMode !== 'lexical'} expanded={panel === 'documents'} />
    </Box>
  );
}
