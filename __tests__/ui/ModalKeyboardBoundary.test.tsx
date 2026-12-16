import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Keyboard, KeyboardAvoidingView, Modal, NativeModules, Platform, Text } from 'react-native';
import { KeyboardAwareModal, KeyboardViewport, ModalKeyboardBoundary, useDockedModalKeyboard, useShortKeyboardViewport } from '../../src/components/ui/ModalKeyboardBoundary';
import { observeAndroidKeyboardInsets } from '../../src/utils/androidKeyboardInsets';

jest.mock('../../src/utils/androidKeyboardInsets', () => ({ observeAndroidKeyboardInsets: jest.fn() }));
jest.mock('react-native-css-interop', () => ({ createInteropElement: jest.requireActual('react').createElement }));

const observe = jest.mocked(observeAndroidKeyboardInsets);
const bridge = Object.getOwnPropertyDescriptor(NativeModules, 'PocketKeyboardInsets');
const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
const stop = jest.fn();

function Sheet() {
  return <Text>{useDockedModalKeyboard() ? 'docked' : 'normal'}</Text>;
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  Object.defineProperty(NativeModules, 'PocketKeyboardInsets', { configurable: true, value: { observe: jest.fn() } });
  observe.mockReturnValue(stop);
});

afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(Platform, 'OS', platform);
  if (bridge) Object.defineProperty(NativeModules, 'PocketKeyboardInsets', bridge);
  else Reflect.deleteProperty(NativeModules, 'PocketKeyboardInsets');
});

it('dismisses the dialog keyboard before closing, even when the keyboard floats', () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  // The activity can report a different IME state from the currently open dialog.
  const activity = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  const close = jest.fn();
  const view = render(<KeyboardAwareModal visible onRequestClose={close}><Sheet /></KeyboardAwareModal>);
  const back = () => fireEvent(view.UNSAFE_getByType(Modal), 'requestClose', {});
  const change = observe.mock.calls[0][1];
  act(() => change(480));
  back();
  act(() => change(null, true));
  back();
  expect(close).not.toHaveBeenCalled();
  expect(dismiss).toHaveBeenCalledTimes(2);
  act(() => change(null));
  activity.mockReturnValue(true);
  back();
  expect(close).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

it('recovers a silent pre-mount observer when the Android dialog opens without remounting the editor', () => {
  const onShow = jest.fn();
  const onRequestClose = jest.fn();
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  const view = render(
    <KeyboardAwareModal visible onShow={onShow} onRequestClose={onRequestClose}><Sheet /></KeyboardAwareModal>,
  );
  const boundary = view.getByTestId('modal-keyboard-boundary');
  const modal = view.UNSAFE_getByType(Modal);
  const first = observe.mock.calls[0][1];
  fireEvent(boundary, 'layout', { nativeEvent: { layout: { height: 804 } } });
  fireEvent(modal, 'show', {});
  expect(onShow).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('modal-keyboard-boundary')).toBe(boundary);
  const current = observe.mock.calls[1][1];
  act(() => current(533));
  act(() => first(null));
  expect(boundary).toHaveStyle({ paddingBottom: 271 });
  expect(view.getByText('docked')).toBeTruthy();
  fireEvent(modal, 'requestClose', {});
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(onRequestClose).not.toHaveBeenCalled();
  act(() => current(null));
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  view.unmount();
  expect(stop).toHaveBeenCalledTimes(2);
});

it('keeps a working observer if the keyboard is hidden at dialog mount', () => {
  const view = render(<KeyboardAwareModal visible><Sheet /></KeyboardAwareModal>);
  const change = observe.mock.calls[0][1];
  act(() => change(null));
  fireEvent(view.UNSAFE_getByType(Modal), 'show', {});
  expect(observe).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  act(() => change(533));
  expect(view.getByText('docked')).toBeTruthy();
});

it('shrinks the screen scroll area only by the covered part, independent of any dialog', () => {
  const view = render(<KeyboardViewport surface="screen"><Sheet /></KeyboardViewport>);
  const screen = view.getByTestId('screen-keyboard-boundary');
  const layout = (height: number) => fireEvent(screen, 'layout', { nativeEvent: { layout: { height } } });
  const change = observe.mock.calls[0][1];
  layout(800);
  act(() => change(500));
  expect(screen).toHaveStyle({ paddingBottom: 300 });
  expect(view.getByText('normal')).toBeTruthy();
  layout(500);
  expect(screen).toHaveStyle({ paddingBottom: 0 });
  layout(650);
  expect(screen).toHaveStyle({ paddingBottom: 150 });
  act(() => change(null, true));
  expect(screen).toHaveStyle({ paddingBottom: 0 });
  act(() => change(450));
  act(() => change(null));
  expect(screen).toHaveStyle({ paddingBottom: 0 });
  view.unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

function AvailableSpace() {
  return <Text>{useShortKeyboardViewport() ? 'compact' : 'full'}</Text>;
}

it.each(['screen', 'modal'] as const)('uses the visible height for compact %s controls only while docked', surface => {
  const view = render(<KeyboardViewport surface={surface}><AvailableSpace /></KeyboardViewport>);
  const boundary = view.getByTestId(`${surface}-keyboard-boundary`);
  const change = observe.mock.calls[0][1];
  const layout = (height: number) => fireEvent(boundary, 'layout', { nativeEvent: { layout: { height } } });
  layout(440);
  expect(view.getByText('full')).toBeTruthy();
  act(() => change(140));
  expect(view.getByText('compact')).toBeTruthy();
  layout(140);
  act(() => change(440));
  expect(view.getByText('compact')).toBeTruthy();
  layout(440);
  expect(view.getByText('full')).toBeTruthy();
  layout(140);
  act(() => change(null, true));
  expect(view.getByText('full')).toBeTruthy();
});

it('moves the sheet by the actual overlap and ignores floating keyboards', () => {
  const view = render(<ModalKeyboardBoundary><Sheet /></ModalKeyboardBoundary>);
  const boundary = view.getByTestId('modal-keyboard-boundary');
  const layout = (height: number) => fireEvent(boundary, 'layout', { nativeEvent: { layout: { height } } });
  const change = observe.mock.calls[0][1];
  layout(800);
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  act(() => change(510));
  expect(view.getByText('docked')).toBeTruthy();
  expect(boundary).toHaveStyle({ paddingBottom: 290 });
  layout(650);
  expect(boundary).toHaveStyle({ paddingBottom: 140 });
  layout(510);
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  layout(490);
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  layout(800);
  act(() => change(null, true));
  expect(view.getByText('normal')).toBeTruthy();
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  act(() => change(488));
  expect(boundary).toHaveStyle({ paddingBottom: 312 });
  act(() => change(null));
  expect(boundary).toHaveStyle({ paddingBottom: 0 });
  view.unmount();
  expect(observe).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
});

it.each(['ios', 'android'])('uses a single keyboard boundary without a native module on %s', os => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  Reflect.deleteProperty(NativeModules, 'PocketKeyboardInsets');
  const view = render(<ModalKeyboardBoundary><Sheet /></ModalKeyboardBoundary>);
  expect(view.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe('padding');
  expect(observe).not.toHaveBeenCalled();
});
