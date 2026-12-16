import { LifecycleStatus, type ModelMetadata } from '../types/models';
import { resolveActiveModelVariant } from './activeModelVariant';
import { getPinnedResourceRole, isChatCatalogModel } from './modelDiscovery';
import { getResourceNameHint, hasTranscriptionName, isTranscriptionArchitecture } from './modelRoles';
import { applyDefaultCatalogModelVariantSelection, applyModelVariantSelection, getSelectableModelVariants } from './modelVariants';

/** Only narrow the catalog view. Keep the complete inventory in the cache and registry. */
export function getChatCatalogModel(model: ModelMetadata): ModelMetadata | undefined {
  const currentIsChat = isChatCatalogModel(model);
  if (model.lifecycleStatus !== LifecycleStatus.AVAILABLE || !model.variants?.length) {
    return currentIsChat ? model : undefined;
  }

  const variants = getSelectableModelVariants(model);
  if (!variants.length) return currentIsChat ? { ...model, variants: undefined } : undefined;
  // Most repositories contain many quantizations of the same model. Only
  // project a new file when a variant can change the purpose of the card.
  // A chat declaration on the selected file may override a repository hint
  // for that file alone. Its siblings have to qualify independently.
  const sharedChatRole = currentIsChat && resolveActiveModelVariant(model)?.roleEvidence === undefined
    && !model.gguf?.['general.task']
    && !model.roleEvidence?.some(entry => entry.role !== 'chat' || entry.fileIdentity);
  // Older summaries can have just the repository architecture. Projecting
  // another quantization discards GGUF metadata for the previously selected file.
  const transcriptionRepo = !model.gguf?.['general.architecture'] && isTranscriptionArchitecture(model.gguf?.architecture);
  const visible = variants.filter(variant => {
    if (variant.fileName === model.resolvedFileName
      && (!model.activeVariantId || model.activeVariantId === variant.variantId)) return currentIsChat;
    if (variant.artifactRole === 'projector_companion' || getPinnedResourceRole(variant.sha256)) return false;
    if (transcriptionRepo && !variant.roleEvidence?.some(entry => entry.role === 'chat' && entry.confidence === 'declared')) return false;
    if (sharedChatRole && variant.roleEvidence === undefined
      && !getResourceNameHint(variant.fileName) && !hasTranscriptionName(variant.fileName)) return true;
    return isChatCatalogModel(applyModelVariantSelection(model, variant.variantId));
  });
  if (!visible.length) return undefined;
  if (visible.length === model.variants.length && currentIsChat) return model;
  const narrowed = { ...model, variants: visible };
  return currentIsChat ? narrowed : applyDefaultCatalogModelVariantSelection(narrowed);
}
