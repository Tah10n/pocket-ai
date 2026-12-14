import React from 'react';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Box } from './box';
import { MaterialSymbols, type MaterialSymbolName } from './MaterialSymbols';
import { Pressable } from './pressable';
import { Text } from './text';

export type ChatActionPanel = 'menu' | 'tools' | 'documents' | 'comparison' | null;

function Action({ icon, label, accessibilityLabel, testID, onPress, expanded, active, disabled, layout }: {
  icon: MaterialSymbolName;
  label: string;
  accessibilityLabel: string;
  testID: string;
  onPress: () => void;
  expanded?: boolean;
  active?: boolean;
  disabled?: boolean;
  layout: 'row' | 'grid' | 'shortcut';
}) {
  const tone = disabled ? 'tertiary' : expanded || active ? 'accent' : 'secondary';
  const placement = layout === 'grid' ? 'w-1/2 flex-row gap-1.5'
    : layout === 'shortcut' ? 'flex-1 flex-row gap-1.5' : 'flex-1 gap-1';
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded, disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress}
      className={`min-h-14 min-w-0 items-center justify-center rounded-xl p-1 active:bg-background-100 ${placement} ${expanded ? 'bg-primary-50' : ''}`}>
      <MaterialSymbols name={icon} size="lg" colorRole={tone} />
      <Text textRole="action" colorRole={tone} className="min-w-0 shrink text-center">{label}</Text>
    </Pressable>
  );
}

export function ChatActionBar({ panel, toolsEnabled, documentMode, showDocuments, compareDisabled, speechDisabled,
  onCompare, onSpeak, onTools, onDocuments }: {
  panel: ChatActionPanel;
  toolsEnabled: boolean;
  documentMode: string;
  showDocuments: boolean;
  compareDisabled: boolean;
  speechDisabled: boolean;
  onCompare: () => void;
  onSpeak: () => void;
  onTools: () => void;
  onDocuments: () => void;
}) {
  const { t } = useTranslation();
  const { width, fontScale } = useWindowDimensions();
  // Allow for the side margins and each button's padding before fitting four labels.
  const labelWidth = (width - 24) / 4 - 8;
  const layout = !panel ? 'shortcut' : labelWidth < 80 * fontScale ? 'grid' : 'row';
  const toolState = t(toolsEnabled ? 'chat.tools.on' : 'chat.tools.off');
  const searchMode = t(`chat.retrieval.modes.${documentMode}`);
  const searchShortcut = documentMode === 'lexical'
    ? t('chat.retrieval.title')
    : `${t('chat.actions.documents')} · ${searchMode}`;
  return (
    <Box className="mx-3 flex-row flex-wrap items-stretch">
      {panel ? (
        <>
          <Action layout={layout} icon="compare-arrows" label={t('chat.actions.compare')} accessibilityLabel={t('comparison.title')}
            testID="chat-compare-two-answers" onPress={onCompare} disabled={compareDisabled} expanded={panel === 'comparison'} />
          <Action layout={layout} icon="volume-up" label={t('chat.actions.speech')} accessibilityLabel={t('tts.title')}
            testID="chat-speech-preview" onPress={onSpeak} disabled={speechDisabled} />
        </>
      ) : null}
      {panel || toolsEnabled ? (
        <Action layout={layout} icon={toolsEnabled ? 'check-circle' : 'build'}
          label={panel ? t('chat.actions.tools') : `${t('chat.actions.tools')} · ${toolState}`}
          accessibilityLabel={`${t('chat.tools.title')}, ${toolState}`}
          testID="chat-tools-expand" onPress={onTools} active={toolsEnabled} expanded={panel === 'tools'} />
      ) : null}
      {panel || showDocuments ? (
        <Action layout={layout} icon="find-in-page"
          label={panel ? t('chat.actions.documents') : searchShortcut}
          accessibilityLabel={`${t('chat.retrieval.title')}, ${searchMode}`}
          testID="chat-retrieval-expand" onPress={onDocuments} active={documentMode !== 'lexical'} expanded={panel === 'documents'} />
      ) : null}
    </Box>
  );
}
