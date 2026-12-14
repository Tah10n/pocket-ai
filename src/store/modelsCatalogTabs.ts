export const MODEL_CATALOG_TABS = ['all', 'downloaded'] as const;

export type ModelsCatalogTab = (typeof MODEL_CATALOG_TABS)[number];

// Explicit picker visits can target the same tab repeatedly. Unlike a bottom-tab
// press, each visit should leave the user with a fresh search field.
export function createModelsCatalogRoute(initialTab: ModelsCatalogTab) {
  return {
    pathname: '/(tabs)/models',
    params: { initialTab, pickerRequest: String(Date.now()) },
  } as const;
}

export function resolveModelsCatalogTab(initialTab?: string): ModelsCatalogTab {
  return initialTab === 'downloaded' ? 'downloaded' : 'all';
}

