import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, NativeModules, Platform, View, type ModalProps } from 'react-native';
import { observeAndroidKeyboardInsets } from '../../utils/androidKeyboardInsets';

const ModalKeyboardContext = createContext(false);
const KeyboardViewportContext = createContext<'normal' | 'docked' | 'short'>('normal');

export function useKeyboardViewportMode() {
  return useContext(KeyboardViewportContext);
}

/** A docked keyboard can leave less space than a header, field and actions need together. */
export function useShortKeyboardViewport() {
  return useKeyboardViewportMode() === 'short';
}

export function useDockedModalKeyboard() {
  return useContext(ModalKeyboardContext);
}

/** A React Native dialog can receive Back while its own keyboard is still open. */
export function KeyboardAwareModal({ children, onRequestClose, onShow, ...props }: ModalProps) {
  const visibleIme = useRef<boolean | null>(null);
  const [windowRevision, setWindowRevision] = useState(0);
  return (
    <Modal {...props} onShow={event => {
      // A heavy Fabric commit can outlast the native observer's initial
      // lookup. Rebind to the mounted dialog only if it never reported
      // insets. A hidden keyboard is a valid first report.
      if (Platform.OS === 'android' && visibleIme.current === null) {
        setWindowRevision(revision => revision + 1);
      }
      onShow?.(event);
    }} onRequestClose={event => {
      if (Platform.OS === 'android' && (visibleIme.current ?? Keyboard.isVisible())) {
        Keyboard.dismiss();
        return;
      }
      onRequestClose?.(event);
    }}>
      <ModalKeyboardBoundary visibleIme={visibleIme} windowRevision={windowRevision}>
        {children}
      </ModalKeyboardBoundary>
    </Modal>
  );
}

type BoundaryProps = {
  children: React.ReactNode;
  visibleIme?: React.RefObject<boolean | null>;
  windowRevision?: number;
};

/** Mount directly under Modal. Its Android dialog owns a different root from the chat. */
export function ModalKeyboardBoundary(props: BoundaryProps) {
  return <KeyboardViewport {...props} surface="modal" />;
}

/** The boundary must span its React root, including the header above a scrolling form. */
export function KeyboardViewport({ surface, children, visibleIme, windowRevision }: BoundaryProps & {
  surface: 'screen' | 'modal';
}) {
  const testID = surface === 'modal' ? 'modal-keyboard-boundary' : 'screen-keyboard-boundary';
  const anchor = useRef<View>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  const native = Platform.OS === 'android' && Boolean(NativeModules.PocketKeyboardInsets?.observe);

  useLayoutEffect(() => {
    if (!native) return;
    let active = true;
    const stop = observeAndroidKeyboardInsets(anchor.current, (top, floating) => {
      if (!active) return;
      if (visibleIme) visibleIme.current = top !== null || Boolean(floating);
      setKeyboardTop(top);
    });
    return () => {
      active = false;
      stop?.();
      if (visibleIme) visibleIme.current = null;
    };
  }, [native, visibleIme, windowRevision]);

  if (!native) {
    return <KeyboardAvoidingView testID={testID} behavior="padding" style={{ flex: 1 }}>{children}</KeyboardAvoidingView>;
  }

  // Android can resize the window, cover it, or do some of both. Only move
  // content by the part of the current root actually covered by the IME.
  const overlap = keyboardTop === null ? 0 : Math.max(0, viewportHeight - keyboardTop);
  const mode = keyboardTop === null ? 'normal'
    : viewportHeight > 0 && viewportHeight - overlap < 320 ? 'short' : 'docked';
  return (
    <View ref={anchor} collapsable={false} testID={testID}
      onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
      style={{ flex: 1, paddingBottom: overlap }}>
      <KeyboardViewportContext.Provider value={mode}>
        {surface === 'modal' ? (
          <ModalKeyboardContext.Provider value={keyboardTop !== null}>{children}</ModalKeyboardContext.Provider>
        ) : children}
      </KeyboardViewportContext.Provider>
    </View>
  );
}
