import React from 'react';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../providers/ThemeProvider';
import { useMaterialEnvironment } from '../design-system/materials/MaterialEnvironmentProvider';
import { canScrollUnderTabBar } from '../design-system/materials/resolver';
import { bottomTabBarMetrics, isFloatingTabBar } from '../utils/tabBarLayout';
import { useFloatingHeaderInset } from '../components/ui/ScreenShell';
import { getNativeBottomSafeAreaInset } from '../utils/safeArea';

const SafeBottomTabBarHeightContext = BottomTabBarHeightContext
  || React.createContext<number | undefined>(undefined);

export function useTabBarContentInset(): number {
  const { resolvedTheme } = useTheme();
  const insets = useSafeAreaInsets();
  const tabBarContextHeight = React.useContext(SafeBottomTabBarHeightContext);
  const isFloating = isFloatingTabBar(resolvedTheme.components.tabBar.presentation);
  const nativeBottomInset = getNativeBottomSafeAreaInset(insets.bottom, Platform.OS);
  const tabBarHeight = tabBarContextHeight ?? (
    isFloating
      ? bottomTabBarMetrics.floatingHeight
      : bottomTabBarMetrics.height + nativeBottomInset
  );

  return isFloating
    ? tabBarHeight + nativeBottomInset + bottomTabBarMetrics.floatingBottomGap
    : 0;
}

export function useFloatingScrollInsets() {
  return {
    paddingTop: useFloatingHeaderInset(),
    paddingBottom: useTabBarContentInset(),
  };
}

/** A live tab bar needs a scrolling backdrop. Otherwise stop the viewport
 * above it so rows cannot peek out underneath the system gesture handle. */
export function useTabListInsets() {
  const { paddingTop, paddingBottom: tabBarInset } = useFloatingScrollInsets();
  const { resolvedTheme } = useTheme();
  const environment = useMaterialEnvironment();
  const marginBottom = tabBarInset > 0 && !canScrollUnderTabBar(resolvedTheme.materials, environment)
    ? tabBarInset
    : 0;
  return { paddingTop, paddingBottom: tabBarInset - marginBottom, marginBottom, tabBarInset };
}
