import type {
  MaterialEnvironment,
  MaterialRecipeDefinition,
  MaterialRendererRecipe,
  MaterialRequest,
  MaterialTone,
  MaterialToneRecipes,
  ThemeMaterialRecipes,
} from './contract';

function getRequestedRecipes(
  materials: ThemeMaterialRecipes,
  request: MaterialRequest,
): MaterialToneRecipes {
  switch (request.role) {
    case 'canvas':
      return materials.canvas[request.variant ?? 'base'];
    case 'content':
      return materials.content[request.variant ?? 'raised'];
    case 'chrome':
      return materials.chrome[request.variant ?? 'header'];
    case 'control':
      return materials.control[request.variant ?? 'inline'];
    case 'overlay':
      return materials.overlay[request.variant ?? 'banner'];
  }
}

function getToneRecipe(
  recipes: MaterialToneRecipes,
  tone: MaterialTone = 'neutral',
): MaterialRecipeDefinition {
  return recipes[tone] ?? recipes.neutral;
}

function isEffectRecipe(recipe: MaterialRendererRecipe): boolean {
  return recipe.renderer === 'blur'
    || recipe.renderer === 'native-liquid-glass'
    || recipe.renderer === 'android-liquid-glass';
}

function isRecipeSupported(
  recipe: MaterialRendererRecipe,
  environment: MaterialEnvironment,
): boolean {
  if (recipe.renderer === 'solid' || recipe.renderer === 'tinted') {
    return true;
  }

  if (recipe.renderer === 'native-liquid-glass') {
    return environment.platform === 'ios'
      && environment.liquidGlassComponentAvailable
      && environment.liquidGlassApiAvailable;
  }

  if (recipe.renderer === 'android-liquid-glass') {
    return environment.platform === 'android'
      && (environment.androidSdkVersion ?? 0) >= 33
      && environment.androidLiquidGlassAvailable;
  }

  if (environment.platform === 'ios') {
    return environment.blurViewAvailable;
  }

  if (environment.platform === 'android') {
    return (environment.androidSdkVersion ?? 0) >= 31
      && environment.androidTargetBlurSupported;
  }

  return false;
}

function resolveDefinition(
  definition: MaterialRecipeDefinition,
  environment: MaterialEnvironment,
): MaterialRendererRecipe {
  const preferred = definition.preferredByPlatform[environment.platform];

  if (isEffectRecipe(preferred) && environment.transparencyState !== 'allowed') {
    return definition.accessibilityFallback;
  }

  if (isRecipeSupported(preferred, environment)) {
    return preferred;
  }

  const platformFallback = definition.platformFallbackByPlatform?.[environment.platform];
  if (platformFallback) {
    if (isEffectRecipe(platformFallback) && environment.transparencyState !== 'allowed') {
      return definition.accessibilityFallback;
    }

    if (isRecipeSupported(platformFallback, environment)) {
      return platformFallback;
    }
  }

  return definition.unsupportedPlatformFallback;
}

export function resolveMaterialRecipe(
  materials: ThemeMaterialRecipes,
  request: MaterialRequest,
  environment: MaterialEnvironment,
): MaterialRendererRecipe {
  return resolveDefinition(
    getToneRecipe(getRequestedRecipes(materials, request), request.tone),
    environment,
  );
}

export function canScrollUnderTabBar(
  materials: ThemeMaterialRecipes,
  environment: MaterialEnvironment,
): boolean {
  return isEffectRecipe(resolveMaterialRecipe(materials, { role: 'chrome', variant: 'tabBar' }, environment));
}

/** These controls share an ancestor with their list. An Android target
 * cannot sample its own descendants, so only independent effects count. */
export function canScrollUnderCatalogControls(
  materials: ThemeMaterialRecipes,
  environment: MaterialEnvironment,
): boolean {
  const local = { ...environment, androidTargetBlurSupported: false };
  return isEffectRecipe(resolveMaterialRecipe(materials, { role: 'chrome', variant: 'header' }, local))
    && isEffectRecipe(resolveMaterialRecipe(materials, { role: 'chrome', variant: 'composer' }, local))
    && isEffectRecipe(resolveMaterialRecipe(materials, { role: 'control', variant: 'floating' }, local));
}

export function themeNeedsAndroidTargetBlur(
  materials: ThemeMaterialRecipes,
  environment: MaterialEnvironment,
): boolean {
  const effectEligibleRecipes = [
    ...Object.values(materials.chrome),
    ...Object.values(materials.control),
    ...Object.values(materials.overlay),
  ];

  return effectEligibleRecipes.some((toneRecipes) => Object.values(toneRecipes)
    .some((definition) => resolveDefinition(definition, environment).renderer === 'blur'));
}

export function themeUsesAndroidLiquidGlass(materials: ThemeMaterialRecipes): boolean {
  const effectEligibleRecipes = [
    ...Object.values(materials.chrome),
    ...Object.values(materials.control),
    ...Object.values(materials.overlay),
  ];

  return effectEligibleRecipes.some((toneRecipes) => Object.values(toneRecipes)
    .some((definition) => definition.preferredByPlatform.android.renderer === 'android-liquid-glass'));
}
