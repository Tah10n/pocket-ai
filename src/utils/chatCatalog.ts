import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { getPinnedResourceRole, isChatCatalogModel } from './modelDiscovery';
import { getResourceNameHint } from './modelRoles';
import { applyDefaultCatalogModelVariantSelection, applyModelVariantSelection, getSelectableModelVariants } from './modelVariants';

/** Only narrow the catalog view. Keep the complete inventory in the cache and registry. */
export function getChatCatalogModel(model: ModelMetadata): ModelMetadata | undefined {
  const currentIsChat = isChatCatalogModel(model);
  if (model.lifecycleStatus !== LifecycleStatus.AVAILABLE || !model.variants?.length) {
    return currentIsChat ? model : undefined;
  }

  const variants = getSelectableModelVariants(model);
  if (!variants.length) return currentIsChat ? model : undefined;
  // Most repositories contain many quantizations of the same model. Only
  // project a new file when a variant can change the purpose of the card.
  const visible = variants.filter(variant => {
    if (variant.fileName === model.resolvedFileName
      && (!model.activeVariantId || model.activeVariantId === variant.variantId)) return currentIsChat;
    if (variant.artifactRole === 'projector_companion' || getPinnedResourceRole(variant.sha256)) return false;
    if (currentIsChat && variant.roleEvidence === undefined && !getResourceNameHint(variant.fileName)
      && !model.roleEvidence?.some(entry => entry.role !== 'chat')) return true;
    return isChatCatalogModel(applyModelVariantSelection(model, variant.variantId));
  });
  if (!visible.length) return undefined;
  if (visible.length === variants.length && currentIsChat) return model;
  const narrowed = { ...model, variants: visible };
  return currentIsChat ? narrowed : applyDefaultCatalogModelVariantSelection(narrowed);
}
