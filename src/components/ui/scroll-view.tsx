import type { ComponentPropsWithRef, ComponentType } from 'react';
import { ScrollView as RNScrollView } from 'react-native';
import { cssInterop } from 'nativewind';

// cssInterop forwards the native scroll ref, but its inferred props omit it.
type ScrollViewProps = ComponentPropsWithRef<typeof RNScrollView> & { className?: string };
export const ScrollView: ComponentType<ScrollViewProps> = cssInterop(RNScrollView, { className: 'style' });

