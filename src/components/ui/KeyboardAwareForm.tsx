import React from 'react';
import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from './box';
import { useKeyboardViewportMode } from './ModalKeyboardBoundary';
import { ScreenContent } from './ScreenShell';
import { ScrollView } from './scroll-view';

interface KeyboardAwareFormProps {
  testID: string;
  header: React.ReactNode;
  children: React.ReactNode;
  actions: React.ReactNode;
  details?: React.ReactNode;
  topSpacing?: 'default' | 'compact';
}

/** Use inside ScreenRoot with avoidKeyboard or inside KeyboardAwareModal.
 * Keep the fields in the same scroll view while moving actions in and out of it.
 */
export function KeyboardAwareForm({ testID, header, children, actions, details, topSpacing = 'default' }: KeyboardAwareFormProps) {
  const insets = useSafeAreaInsets();
  const mode = useKeyboardViewportMode();
  const short = mode === 'short';
  return (
    <>
      {!short ? header : null}
      <ScreenContent
        testID={`${testID}-content`}
        className="flex-1"
        style={short ? { paddingTop: insets.top + 4, paddingBottom: 0 } : { paddingBottom: 0 }}
        topSpacing={topSpacing}
        respectFloatingHeader={!short}
      >
        <ScrollView
          testID={`${testID}-scroll`}
          className="flex-1"
          showsVerticalScrollIndicator={false}
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : short ? 'none' : 'on-drag'}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1 }}
        >
          {children}
          {short ? <Box className="pt-3">{actions}</Box> : null}
          {details}
        </ScrollView>
      </ScreenContent>
      {!short ? (
        <ScreenContent
          testID={`${testID}-footer`}
          className="pt-3"
          includeBottomSafeArea={mode === 'normal'}
          style={mode === 'docked' ? { paddingBottom: 10 } : undefined}
          respectFloatingHeader={false}
        >
          {actions}
        </ScreenContent>
      ) : null}
    </>
  );
}
