import React from 'react';

export const ChatTabBarVisibilityContext = React.createContext<((hidden: boolean) => void) | null>(null);

export function useChatTabBarVisibility(hidden: boolean) {
  const setHidden = React.useContext(ChatTabBarVisibilityContext);
  React.useLayoutEffect(() => {
    if (!hidden || !setHidden) return;
    setHidden(true);
    return () => setHidden(false);
  }, [hidden, setHidden]);
}
