import {
  buildCatalogModelVariants, getMtpDraftCompanionEntries, getProjectorCompanionEntries,
  isCatalogModelSupported, isEligibleGgufEntry, isPreferredQuantFileName, selectTreeEntryForModel,
} from '../../src/services/ModelCatalogFileSelector';
import {
  buildModelMetadataFromPayload, createFallbackModel, transformHFResponse,
} from '../../src/services/ModelCatalogTransformer';
import { normalizePersistedModelMetadata } from '../../src/services/ModelMetadataNormalizer';
import { LifecycleStatus } from '../../src/types/models';
import { getChatCatalogModel } from '../../src/utils/chatCatalog';
import { isSplitGgufDownloadUrl, isSplitGgufFileName } from '../../src/utils/ggufSelection';
import { buildDraftModelMtpConfig, getConfiguredMtpDraftArtifact, resolveEffectiveSpeculativeDecoding } from '../../src/utils/modelSpeculativeDecoding';

const id = 'org/flash-gguf';
const first = 'UD-IQ4_XS/Flash-UD-IQ4_XS-00001-of-00004.gguf';
const complete = 'Flash-Q5_K_M.gguf';
const split = [
  { rfilename: first, size: 10_946_368 },
  { rfilename: 'Flash-Q4_K_M-00002-of-00004.gguf', size: 48_000_000_000 },
  { rfilename: 'Flash-00004-of-00004.GGUF' },
];
const companions = [
  { rfilename: 'MTP/mtp-Flash-Q8_0.gguf', size: 4_137_429_120 },
  { rfilename: 'mmproj-F16.gguf', size: 904_004_000 },
];
const stale = {
  ...createFallbackModel(id), resolvedFileName: first, activeVariantId: first,
  downloadUrl: 'https://huggingface.co/' + id + '/resolve/main/' + first,
  size: split[0].size!, fitsInRam: true, allowUnknownSizeDownload: true,
};

describe('numbered GGUF split files', () => {
  it.each(split)('excludes every real part, independent of size ($rfilename)', part => {
    expect(isSplitGgufFileName(part.rfilename)).toBe(true);
    expect(isEligibleGgufEntry(part)).toBe(false);
    expect(isPreferredQuantFileName(part.rfilename)).toBe(false);
  });

  it.each([
    'model-00000-of-00004.gguf', 'model-00005-of-00004.gguf', 'model-00001-of-00001.gguf',
    'model-1-of-4.gguf', 'model-00001-of-00004-Q4_K_M.gguf', 'folder-00001-of-00004.gguf/model.gguf',
    'model-00001of00004.gguf', '-00001-of-00002.gguf', 'ordinary.gguf',
  ])('keeps unrelated filenames selectable (%s)', fileName => {
    expect(isSplitGgufFileName(fileName)).toBe(false);
    expect(isEligibleGgufEntry({ rfilename: fileName, size: 10_946_368 })).toBe(true);
  });

  it('recognizes URL-encoded paths without matching query strings or fragments', () => {
    expect(isSplitGgufDownloadUrl('https://cdn.example/a%2Fb%2D00002-of-00002%2Egguf?download=1')).toBe(true);
    expect(isSplitGgufDownloadUrl('https://cdn.example/a.gguf?file=' + first)).toBe(false);
    expect(isSplitGgufDownloadUrl('https://cdn.example/a.gguf#' + first)).toBe(false);
  });

  it('never promotes a shard, projector or draft, including gated repositories with summary metadata', () => {
    const siblings = [...split, ...companions];
    const payload = { id, gated: true, tags: ['gguf'], gguf: { total: 10_946_368 }, siblings };
    expect(transformHFResponse([payload], null, null)).toEqual([]);
    expect(transformHFResponse([{ ...payload, gated: false, siblings: split }], null, null)).toEqual([]);
    expect(buildCatalogModelVariants(siblings)).toEqual([]);
    expect(selectTreeEntryForModel(stale, siblings)).toBeUndefined();
    expect(buildModelMetadataFromPayload(payload, null, null, stale)).toMatchObject({
      size: null, fitsInRam: null, resolvedFileName: undefined, requiresTreeProbe: true, allowUnknownSizeDownload: false,
    });
  });

  it('retains the complete sibling and only complete projectors and drafts during ranking and refresh', () => {
    const whole = { rfilename: complete, size: 3_000_000_000 };
    const siblings = [...split, ...companions, whole,
      { rfilename: 'mmproj-00001-of-00002.gguf' }, { rfilename: 'MTP/mtp-00002-of-00002.gguf' }];
    expect(getProjectorCompanionEntries(siblings)).toEqual([companions[1]]);
    expect(getMtpDraftCompanionEntries(siblings)).toEqual([companions[0]]);
    const tree = siblings.map(item => ({ path: item.rfilename }));
    expect(selectTreeEntryForModel(stale, tree)?.path).toBe(complete);
    for (const model of [
      transformHFResponse([{ id, siblings }], null, null)[0],
      buildModelMetadataFromPayload({ id, siblings }, null, null, stale),
    ]) {
      expect(model.resolvedFileName).toBe(complete);
      expect(model.size).toBe(whole.size);
      expect(model.variants?.map(variant => variant.fileName)).toEqual([complete]);
      expect(model.downloadUrl).toContain(complete);
    }
  });

  it('does not attribute an ambiguous repository total to an unsized complete file', () => {
    const [model] = transformHFResponse([{ id, gguf: { total: 10_946_368 },
      siblings: [...split, { rfilename: complete }] }], null, null);
    expect(model).toMatchObject({ resolvedFileName: complete, size: null, requiresTreeProbe: true });
  });

  it('prevents stale remote fit and chat claims while preserving local ownership for removal', () => {
    const model = normalizePersistedModelMetadata(stale);
    expect(model).toMatchObject({ size: null, fitsInRam: null, allowUnknownSizeDownload: false });
    expect(isCatalogModelSupported(model)).toBe(false);
    expect(getChatCatalogModel(model)).toBeUndefined();
    expect(getChatCatalogModel(normalizePersistedModelMetadata({ ...stale, resolvedFileName: undefined,
      activeVariantId: undefined }))).toBeUndefined();
    const local = normalizePersistedModelMetadata({ ...stale, localPath: 'downloaded.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED, downloadProgress: 1 });
    expect(local).toMatchObject({ localPath: 'downloaded.gguf', lifecycleStatus: LifecycleStatus.DOWNLOADED, size: stale.size });
    expect(getChatCatalogModel(local)).toBeUndefined();
  });
});

describe('auxiliary GGUF files in chat repositories', () => {
  const matrix = { rfilename: 'imatrix-swiftfn-v1mix.gguf', size: 580_038_816 };
  const cached = {
    ...stale, resolvedFileName: matrix.rfilename, activeVariantId: matrix.rfilename,
    size: matrix.size, downloadUrl: 'https://cdn.example/aux%2Fimatrix%2Dswiftfn-v1mix.gguf?download=1',
  };

  it('never substitutes a calibration matrix for split weights, even with a projector and chat tags', () => {
    const siblings = [...split, matrix, companions[1]];
    const payload = { id, siblings, tags: ['gguf', 'imatrix', 'conversational'], pipeline_tag: 'image-text-to-text' };
    expect(transformHFResponse([payload], null, null)).toEqual([]);
    expect(transformHFResponse([{ ...payload, gated: true, gguf: { total: matrix.size } }], null, null)).toEqual([]);
    expect(buildCatalogModelVariants(siblings)).toEqual([]);
    expect(selectTreeEntryForModel(cached, siblings)).toBeUndefined();
    expect(buildModelMetadataFromPayload(payload, null, null, cached)).toMatchObject({
      size: null, fitsInRam: null, resolvedFileName: undefined, requiresTreeProbe: true, allowUnknownSizeDownload: false,
    });
  });

  it('removes a stale fit claim but keeps the original local file available in storage', () => {
    for (const record of [cached, { ...cached, resolvedFileName: undefined, activeVariantId: undefined }]) {
      const model = normalizePersistedModelMetadata(record);
      expect(model).toMatchObject({ size: null, fitsInRam: null, allowUnknownSizeDownload: false });
      expect(getChatCatalogModel(model)).toBeUndefined();
    }
    const local = normalizePersistedModelMetadata({ ...cached, localPath: 'owned.gguf',
      lifecycleStatus: LifecycleStatus.DOWNLOADED, downloadProgress: 1 });
    expect(local).toMatchObject({ localPath: 'owned.gguf', size: matrix.size, lifecycleStatus: LifecycleStatus.DOWNLOADED });
    expect(getChatCatalogModel(local)).toBeUndefined();
  });

  it('does not pair a DFlash draft or calibration file with a model as a native MTP draft', () => {
    const mtp = { rfilename: 'MTP/mtp-Flash-Q4_K.gguf', size: 1_250_000_000 };
    const files = [
      { rfilename: 'MTP/dflash-Flash-Q8_0.gguf', size: 431_124_544 },
      { rfilename: 'MTP/imatrix-mtp.gguf', size: 129_900_000 },
      mtp, { rfilename: complete, size: 3_000_000_000 },
    ];
    expect(getMtpDraftCompanionEntries(files)).toEqual([mtp]);
    expect(buildCatalogModelVariants(files).map(v => v.fileName)).toEqual([complete]);
  });

  it.each(['MTP/dflash-Flash-Q8_0.gguf', 'MTP/imatrix-mtp.gguf'])(
    'ignores a previously auto-selected %s on restart and same-revision refresh', remoteFileName => {
      const payload = { id, sha: 'version-a', siblings: [
        { rfilename: complete, size: 3_000_000_000 }, { rfilename: remoteFileName, size: 420_000_000 },
      ] };
      const [model] = transformHFResponse([payload], null, null);
      const artifact = {
        id: 'old-draft', kind: 'speculative_draft' as const, requiredFor: ['text' as const],
        remoteFileName, downloadUrl: 'https://cdn.example/' + encodeURIComponent(remoteFileName),
        installState: 'remote' as const, sizeBytes: 420_000_000,
      };
      const config = buildDraftModelMtpConfig(artifact);
      const previous = { ...model, artifacts: [artifact], speculativeDecoding: config,
        variants: model.variants?.map(variant => ({ ...variant, speculativeDecoding: config })) };
      const refreshed = buildModelMetadataFromPayload(payload, { totalMemoryBytes: 12_000_000_000 }, null, {
        ...previous, artifacts: [{ ...artifact, sizeBytes: 17_000_000_000 }],
      });
      expect(refreshed.fitsInRam).toBe(true);
      expect(refreshed.memoryFitDecision).toBe(refreshed.variants?.[0].ramFit);
      expect(resolveEffectiveSpeculativeDecoding(previous)).toBeUndefined();
      expect(resolveEffectiveSpeculativeDecoding({ artifacts: [artifact] })).toBeUndefined();
      expect(getConfiguredMtpDraftArtifact({ ...previous, artifacts: [{ ...artifact, remoteFileName: 'generic.gguf' }] })).toBeUndefined();
      for (const current of [
        normalizePersistedModelMetadata(previous),
        buildModelMetadataFromPayload(payload, null, null, previous),
      ]) {
        expect(current.resolvedFileName).toBe(complete);
        expect(current.artifacts?.some(file => file.kind === 'speculative_draft')).toBeFalsy();
        expect(current.speculativeDecoding).toBeUndefined();
        expect(current.variants?.[0].speculativeDecoding).toBeUndefined();
        expect(resolveEffectiveSpeculativeDecoding(current)).toBeUndefined();
      }
      const installed = normalizePersistedModelMetadata({ ...previous, artifacts: [
        { ...artifact, localPath: 'owned-draft.gguf', installState: 'installed' },
      ] });
      expect(installed.artifacts?.find(file => file.id === artifact.id)?.localPath).toBe('owned-draft.gguf');
      expect(installed.speculativeDecoding).toBeUndefined();
      expect(resolveEffectiveSpeculativeDecoding(installed)).toBeUndefined();
    });

  it.each([
    'imatrix.gguf', 'imatrix_unsloth.gguf', 'aux/Model.IMATRIX.GGUF', 'folder\\imatrix-prev-0.gguf',
    'vision/Flash-vocab.gguf', 'ggml-vocab-model.gguf', 'vision/Flash-Vision-Encoder.gguf',
    'aux/Model-patch-all-5.gguf', 'Model-refusal-direction.gguf', 'Model-control-vector.gguf',
    'dflash-Model-Q8_0.gguf', 'DFlash2/Flash-DFlash2-Q4_K_M.gguf', 'Flash-draft-Q4_0.gguf',
  ])('skips %s in both the variant picker and tree lookup', rfilename => {
    const aux = { rfilename, size: matrix.size };
    const whole = { rfilename: complete, size: 3_000_000_000 };
    expect(isEligibleGgufEntry(aux)).toBe(false);
    expect(buildCatalogModelVariants([aux, whole]).map(v => v.fileName)).toEqual([complete]);
    expect(selectTreeEntryForModel({ ...cached, resolvedFileName: rfilename }, [aux, whole])).toBe(whole);
  });

  it.each([
    'Model-Q4_K_M-imatrix.gguf', 'Model-iMatrix-NVFP4-MTP.gguf', 'imatrix-Model-IQ3_XXS.gguf',
    'Model-IQ2XXS-w2Q2K-chat-imatrix.gguf', 'Model-imatrix-Q4_0.gguf', 'imatrix/model.gguf',
    'Imatrixed.gguf', 'Model-extended-vocab-Q4_K_M.gguf', 'Model-patched-Q5_K_M.gguf',
  ])('retains full weights quantized with a matrix and unrelated filenames (%s)', rfilename => {
    const whole = { rfilename, size: 3_000_000_000 };
    const siblings = [matrix, whole];
    const [model] = transformHFResponse([{ id, tags: ['gguf', 'imatrix'], siblings }], null, null);
    expect(getChatCatalogModel(model)?.resolvedFileName).toBe(rfilename);
    expect(model.variants?.map(variant => variant.fileName)).toEqual([rfilename]);
    expect(selectTreeEntryForModel(cached, siblings)).toBe(whole);
  });
});

describe('adapter names and remote selection identity', () => {
  const adapter = 'nested/Base-Repair-LoRA.gguf';
  const small = { rfilename: adapter, size: 110_000_000 };
  const whole = { rfilename: complete, size: 3_000_000_000 };
  const selected = {
    ...stale, resolvedFileName: adapter, activeVariantId: adapter,
    downloadUrl: 'https://cdn.example/nested%2FBase-Repair%2DLoRA%2Egguf?raw=1',
    size: small.size,
  };

  it.each([
    'Flash-LoRA-r2.gguf', 'Flash-LoRA_R16-Q4_K_M.gguf', 'Flash-LoRA-rank-32.gguf', 'Flash-adapter-r8-F16.gguf',
  ])('excludes rank-suffixed adapters from selection, variants and cached downloads (%s)', fileName => {
    const entry = { rfilename: fileName, size: small.size };
    expect(isEligibleGgufEntry(entry)).toBe(false);
    expect(buildCatalogModelVariants([entry, whole]).map(v => v.fileName)).toEqual([complete]);
    const cached = normalizePersistedModelMetadata({ ...stale, resolvedFileName: undefined, activeVariantId: undefined,
      downloadUrl: 'https://cdn.example/files%2F' + fileName, size: entry.size });
    expect(getChatCatalogModel(cached)).toBeUndefined();
    expect(cached).toMatchObject({ size: null, fitsInRam: null, allowUnknownSizeDownload: false });
  });

  it('does not promote a ranked LoRA alongside split weights and a projector, even on an exact cache hit', () => {
    const ranked = { rfilename: 'Flash-P3-LoRA-r2-F16.gguf', size: 69_074_656 };
    const siblings = [ranked, { rfilename: 'mmproj-BF16.gguf', size: 902_822_144 }, ...split];
    const tree = siblings.map(({ rfilename, size }) => ({ path: rfilename, size }));
    const cached = { ...stale, resolvedFileName: ranked.rfilename, activeVariantId: ranked.rfilename,
      downloadUrl: 'https://cdn.example/' + ranked.rfilename, size: ranked.size };
    expect(transformHFResponse([{ id, siblings }], null, null)).toEqual([]);
    expect(buildCatalogModelVariants(siblings)).toEqual([]);
    expect(selectTreeEntryForModel(cached, tree)).toBeUndefined();
    expect(selectTreeEntryForModel(cached, [...tree, { path: complete, size: whole.size }])?.path).toBe(complete);
    expect(getChatCatalogModel(normalizePersistedModelMetadata(cached))).toBeUndefined();
  });

  it.each(['Flash-merged-LoRA-r2-Q4_K_M.gguf', 'Flash-LoRA-r2-merged.gguf', 'LoRA-r2/Flash-Q5_K_M.gguf'])(
    'keeps merged weights and ordinary models in rank-named folders (%s)', rfilename => {
      const [model] = transformHFResponse([{ id, siblings: [{ ...whole, rfilename }] }], null, null);
      expect(getChatCatalogModel(model)?.resolvedFileName).toBe(rfilename);
    });

  it('never turns a cached adapter or its RAM estimate into a chat model', () => {
    for (const record of [
      selected, { ...selected, resolvedFileName: undefined, activeVariantId: undefined },
      { ...selected, resolvedFileName: undefined, downloadUrl: 'https://cdn.example/download' },
    ]) {
      const model = normalizePersistedModelMetadata(record);
      expect(isCatalogModelSupported(model)).toBe(false);
      expect(getChatCatalogModel(model)).toBeUndefined();
      expect(model).toMatchObject({ size: null, fitsInRam: null, allowUnknownSizeDownload: false });
    }
    expect(getChatCatalogModel({ ...selected, resolvedFileName: complete, activeVariantId: complete,
      downloadUrl: 'https://cdn.example/' + complete + '?ref=' + adapter })).toBeDefined();
    const local = normalizePersistedModelMetadata({
      ...selected, localPath: 'kept.gguf', lifecycleStatus: LifecycleStatus.DOWNLOADED,
    });
    expect(getChatCatalogModel(local)).toBeUndefined();
    expect(local).toMatchObject({ localPath: 'kept.gguf', size: small.size });
  });

  it('filters stale picker rows even when the selected file is already chat eligible', () => {
    const [model] = transformHFResponse([{ id, siblings: [whole] }], null, null);
    const variants = [...model.variants!, {
      fileName: adapter, variantId: adapter, size: small.size, quantizationLabel: 'GGUF',
    }];
    expect(getChatCatalogModel({ ...model, variants })?.variants?.map(v => v.fileName)).toEqual([complete]);
    expect(variants).toHaveLength(2);
    expect(isPreferredQuantFileName('Base-LoRA-Q4_K_M.gguf')).toBe(false);
  });

  it('avoids using an adapter total or a stale selected file after refreshing details', () => {
    const payload = { id, gated: true, siblings: [small], gguf: { total: small.size } };
    expect(transformHFResponse([payload], null, null)).toEqual([]);
    expect(buildModelMetadataFromPayload(payload, null, null, selected)).toMatchObject({
      resolvedFileName: undefined, size: null, fitsInRam: null, requiresTreeProbe: true,
    });
    const mixed = { ...payload, siblings: [small, { rfilename: complete }] };
    for (const model of [
      transformHFResponse([mixed], null, null)[0],
      buildModelMetadataFromPayload(mixed, null, null, selected),
    ]) {
      expect(model).toMatchObject({ resolvedFileName: complete, size: null, fitsInRam: null });
      expect(model.downloadUrl).toContain(complete);
      expect(model.variants?.map(v => v.fileName)).toEqual([complete]);
    }
  });

  it.each([{ 'general.type': 'adapter' }, { 'adapter.type': 'lora' }])(
    'applies a repository adapter declaration only to an unambiguous single file (%#)', declaration => {
      const gguf = { ...declaration, total: whole.size };
      const single = { id, gguf, siblings: [whole] };
      const mixed = { ...single, siblings: [whole, small] };
      for (const model of [
        transformHFResponse([single], null, null)[0],
        buildModelMetadataFromPayload(single, null, null, createFallbackModel(id)),
      ]) {
        expect(isCatalogModelSupported(model)).toBe(false);
        expect(getChatCatalogModel(model)).toBeUndefined();
      }
      for (const model of [
        transformHFResponse([mixed], null, null)[0],
        buildModelMetadataFromPayload(mixed, null, null, createFallbackModel(id)),
      ]) {
        expect(getChatCatalogModel(model)?.resolvedFileName).toBe(complete);
      }
    });

  it('compares a draft with the base model size without using a smaller adapter as the reference', () => {
    const draft = { rfilename: 'Flash-MTP.gguf', size: 250_000_000 };
    expect(getMtpDraftCompanionEntries([whole, small, draft])).toEqual([draft]);
    expect(buildCatalogModelVariants([whole, small, draft]).map(v => v.fileName)).toEqual([complete]);
  });
});
