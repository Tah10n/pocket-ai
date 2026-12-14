import { DeviceEventEmitter, findNodeHandle, NativeModules, type View } from 'react-native';
import { observeAndroidKeyboardInsets } from '../../src/utils/androidKeyboardInsets';

jest.mock('react-native', () => ({
    NativeModules: {},
    findNodeHandle: jest.fn(),
    DeviceEventEmitter: jest.requireActual('react-native').DeviceEventEmitter,
}));

describe('Android keyboard insets subscription', () => {
    const anchor = {} as View;
    const observe = jest.fn();
    const stopObserving = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        NativeModules.PocketKeyboardInsets = { observe, stopObserving };
        jest.mocked(findNodeHandle).mockReturnValue(42);
    });

    it('falls back to RN when the anchor or native bridge is unavailable', () => {
        const onChange = jest.fn();
        expect(observeAndroidKeyboardInsets(null, onChange)).toBeUndefined();
        jest.mocked(findNodeHandle).mockReturnValueOnce(null);
        expect(observeAndroidKeyboardInsets(anchor, onChange)).toBeUndefined();
        delete NativeModules.PocketKeyboardInsets;
        expect(observeAndroidKeyboardInsets(anchor, onChange)).toBeUndefined();
        expect(observe).not.toHaveBeenCalled();
    });

    it('only exposes a floating IME for an explicit flag with no reported bottom edge', () => {
        const onChange = jest.fn();
        const stop = observeAndroidKeyboardInsets(anchor, onChange);
        const session = observe.mock.calls[0][1];
        const emit = (top: number, visibleWithoutBottomInset: unknown, id = session) =>
            DeviceEventEmitter.emit('pocketKeyboardInsets', { session: id, top, visibleWithoutBottomInset });
        emit(-1, true, session - 1);
        emit(-1, 'true');
        emit(-1, true);
        emit(-1, false);
        emit(533, true);
        stop?.();
        expect(onChange.mock.calls).toEqual([[null], [null, true], [null], [533]]);
    });

    it('ignores old sessions, rejects invalid edges and removes its subscription', () => {
        const onChange = jest.fn();
        const first = observeAndroidKeyboardInsets(anchor, onChange);
        const previous = observe.mock.calls[0][1];
        first?.();
        const stop = observeAndroidKeyboardInsets(anchor, onChange);
        const session = observe.mock.calls[1][1];
        const emit = (id: number, top: number) =>
            DeviceEventEmitter.emit('pocketKeyboardInsets', { session: id, top });
        expect(observe).toHaveBeenLastCalledWith(42, session);
        emit(previous, 533);
        emit(session, NaN);
        emit(session, -2);
        emit(session, 233);
        emit(session, 193);
        emit(session, -1);
        stop?.();
        emit(session, 500);
        expect(onChange.mock.calls).toEqual([[233], [193], [null]]);
        expect(stopObserving.mock.calls).toEqual([[previous], [session]]);
    });
});
