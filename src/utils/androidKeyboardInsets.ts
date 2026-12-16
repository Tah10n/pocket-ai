import { DeviceEventEmitter, findNodeHandle, NativeModules, type View } from 'react-native';

let nextSession = 0;

/** The native observer reports the IME edge in the same root as View.measure(). */
export function observeAndroidKeyboardInsets(
    anchor: View | null,
    onChange: (top: number | null, visibleWithoutBottomInset?: boolean) => void,
) {
    const observer = NativeModules.PocketKeyboardInsets;
    if (!anchor || !observer?.observe || !observer.stopObserving) return;
    const tag = findNodeHandle(anchor);
    if (tag == null) return;

    const session = ++nextSession;
    const subscription = DeviceEventEmitter.addListener('pocketKeyboardInsets', event => {
        if (event?.session !== session || !Number.isFinite(event.top) || (event.top < 0 && event.top !== -1)) return;
        if (event.top === -1 && event.visibleWithoutBottomInset === true) {
            onChange(null, true);
        } else {
            onChange(event.top === -1 ? null : event.top);
        }
    });
    observer.observe(tag, session);
    return () => {
        subscription.remove();
        observer.stopObserving(session);
    };
}
