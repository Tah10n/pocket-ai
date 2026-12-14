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
import { isSplitGgufDownloadUrl, isSplitGgufFileName } from '../../src/utils/splitGguf';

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
