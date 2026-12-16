import {
  DECIMAL_GIGABYTE,
  UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES,
  UNKNOWN_SPECULATIVE_DRAFT_MEMORY_FIT_FALLBACK_BYTES,
  formatDeviceBytes,
  formatModelFileSize,
  formatModelSizeBreakdown,
  getModelDisplayArtifactSizeBytes,
  getModelDisplayProjectorCandidates,
  getModelStoredMemoryFitSizeBytes,
  getModelStoredArtifactsSizeBytes,
  getModelDisplaySelectedProjectorId,
  getProjectorMemoryFitSizeBytes,
  getProjectorArtifactsSizeBytes,
  getStoredProjectorMemoryFitSizeBytes,
  getStoredProjectorArtifactsSizeBytes,
  normalizePositiveByteSize,
} from '../../src/utils/modelSize';
import { LifecycleStatus } from '../../src/types/models';
import { buildProjectorArtifactId } from '../../src/utils/modelProjectors';

describe('modelSize', () => {
  it('formats measured memory and disk sizes with decimal units in the current language', () => {
    expect(formatDeviceBytes(271_000_000, 'ru')).toBe('271 МБ');
    expect(formatDeviceBytes(1_298_000_000, 'ru-RU')).toBe('1,3 ГБ');
    expect(formatDeviceBytes(16_777_216_000, 'ru_RU')).toBe('16,8 ГБ');
    expect(formatDeviceBytes(16_777_216_000, 'en')).toBe('16.8 GB');
    expect(formatDeviceBytes(12_000_000_000, 'en', 'compact')).toBe('12 GB');
    expect(formatDeviceBytes(456_000, 'ru', 'compact')).toBe('456 КБ');
    expect(formatDeviceBytes(4_000_000, 'ru', 'compact')).toBe('4,0 МБ');
    expect(formatDeviceBytes(512, 'ru')).toBe('512 Б');
    expect(formatDeviceBytes(0, 'ru')).toBe('0 МБ');
    expect(formatDeviceBytes(0)).toBe('0 MB');
    expect(formatDeviceBytes(-1, 'ru')).toBe('—');
    expect(formatDeviceBytes(NaN)).toBe('—');
  });

  it('keeps the picked file size separate from the size including companions', () => {
    expect(formatModelSizeBreakdown(16_560_000_000, 17_930_000_000, 'Unknown')).toEqual({
      fileLabel: '16.56 GB',
      combinedLabel: '17.93 GB',
    });
    expect(formatModelSizeBreakdown(3_800_000_000, 3_800_000_000, 'Unknown')).toEqual({
      fileLabel: '3.80 GB',
      combinedLabel: null,
    });
    expect(formatModelSizeBreakdown(null, null, 'Unknown')).toEqual({
      fileLabel: 'Unknown',
      combinedLabel: null,
    });
  });

  it('includes the enabled Gemma MTP draft in display, stored, and memory-fit sizes', () => {
    const draftArtifactId = 'mtp-draft-gemma';
    const model = {
      size: 1_000,
      artifacts: [{
        id: draftArtifactId,
        kind: 'speculative_draft' as const,
        requiredFor: ['text' as const],
        remoteFileName: 'MTP/gemma-MTP.gguf',
        downloadUrl: 'https://example.com/gemma-MTP.gguf',
        sizeBytes: 400,
        localPath: 'gemma-mtp.gguf',
        installState: 'installed' as const,
      }],
      speculativeDecoding: {
        type: 'mtp' as const,
        mode: 'draft_model' as const,
        enabled: true,
        maxDraftTokens: 3,
        draftArtifactId,
      },
    };

    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_400);
    expect(getModelStoredArtifactsSizeBytes(model)).toBe(1_400);
    expect(getModelStoredMemoryFitSizeBytes(model)).toBe(1_400);
    expect(getModelDisplayArtifactSizeBytes(model, undefined, undefined, undefined, false)).toBe(1_000);
    expect(getModelStoredArtifactsSizeBytes(model)).toBe(1_400);
    expect(getModelStoredMemoryFitSizeBytes(model, { mtpEnabledOverride: false })).toBe(1_000);
  });

  it('uses an unknown-size MTP draft fallback only for memory fit', () => {
    const draftArtifactId = 'mtp-draft-unknown';
    const model = {
      size: 1_000,
      artifacts: [{
        id: draftArtifactId,
        kind: 'speculative_draft' as const,
        requiredFor: ['text' as const],
        remoteFileName: 'MTP/gemma-MTP.gguf',
        downloadUrl: 'https://example.com/gemma-MTP.gguf',
        sizeBytes: null,
        localPath: 'gemma-mtp.gguf',
        installState: 'installed' as const,
      }],
      speculativeDecoding: {
        type: 'mtp' as const,
        mode: 'draft_model' as const,
        enabled: true,
        maxDraftTokens: 3,
        draftArtifactId,
      },
    };

    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_000);
    expect(getModelStoredArtifactsSizeBytes(model)).toBe(1_000);
    expect(getModelStoredMemoryFitSizeBytes(model)).toBe(
      1_000 + UNKNOWN_SPECULATIVE_DRAFT_MEMORY_FIT_FALLBACK_BYTES,
    );
  });
  it('normalizes positive byte sizes and rejects invalid values', () => {
    expect(normalizePositiveByteSize(10.4)).toBe(10);
    expect(normalizePositiveByteSize(null)).toBeNull();
    expect(normalizePositiveByteSize(Number.NaN)).toBeNull();
    expect(normalizePositiveByteSize(0)).toBeNull();
    expect(normalizePositiveByteSize(-1)).toBeNull();
  });

  it('keeps two decimal places to compare variants of at least one GB', () => {
    expect(formatModelFileSize(DECIMAL_GIGABYTE, 'Unknown')).toBe('1.00 GB');
    expect(formatModelFileSize(1.5 * DECIMAL_GIGABYTE, 'Unknown')).toBe('1.50 GB');
  });

  it('uses Russian units and a decimal comma for both sizes and never rounds a tiny file down to zero', () => {
    expect(formatModelSizeBreakdown(130_000_000, 240_000_000, 'Unknown', 'ru-RU')).toEqual({
      fileLabel: '130 МБ', combinedLabel: '240 МБ',
    });
    expect(formatModelFileSize(3_500_000, 'Unknown', 'ru')).toBe('3,5 МБ');
    expect(formatModelFileSize(3_500_000, 'Unknown', 'en')).toBe('3.5 MB');
    expect(formatModelFileSize(144_811_552, 'Unknown')).toBe('145 MB');
    expect(formatModelFileSize(512, 'Unknown')).toBe('512 B');
    expect(formatModelFileSize(null, 'Неизвестно', 'ru')).toBe('Неизвестно');
  });

  it('only adds complete local extras to the installed variant, once per file', () => {
    const adapter = {
      id: 'adapter', kind: 'lora_adapter' as const, installState: 'installed' as const, requiredFor: [],
      remoteFileName: 'adapter.gguf', localPath: 'a.gguf', downloadUrl: 'https://example.com/adapter.gguf',
      sizeBytes: 4_899_520,
    };
    const size = 144_811_552;
    const variant = { variantId: 'q8', quantizationLabel: 'Q8_0', fileName: 'base.gguf', size };
    const model = {
      size, resolvedFileName: variant.fileName, localPath: 'base.gguf', lifecycleStatus: LifecycleStatus.DOWNLOADED,
      activeVariantId: variant.variantId, variants: [variant, { ...variant, variantId: 'alt', fileName: 'other.gguf' }],
      artifacts: [
        adapter,
        { ...adapter, id: 'second-label' },
        { ...adapter, id: 'pending', localPath: 'partial.gguf', installState: 'paused' as const },
        { ...adapter, id: 'alias', localPath: 'base.gguf' },
        { ...adapter, id: 'missing', localPath: undefined },
      ],
    };
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(149_711_072);
    expect(getModelDisplayArtifactSizeBytes({ ...model, activeVariantId: 'base.gguf' })).toBe(149_711_072);
    expect(getModelStoredMemoryFitSizeBytes(model)).toBe(size);
    expect(getModelDisplayArtifactSizeBytes({ ...model, activeVariantId: 'alt' })).toBe(size);
    expect(getModelDisplayArtifactSizeBytes({ ...model, activeVariantId: 'stale' })).toBe(size);
    expect(getModelDisplayArtifactSizeBytes({ ...model, lifecycleStatus: LifecycleStatus.AVAILABLE })).toBe(size);
    expect(getModelDisplayArtifactSizeBytes({ ...model, localPath: undefined })).toBe(size);
    expect(getModelDisplayArtifactSizeBytes(model, 123_000_000)).toBe(123_000_000);
  });

  it('returns the unknown label for invalid values', () => {
    expect(formatModelFileSize(null, 'Unknown')).toBe('Unknown');
    expect(formatModelFileSize(undefined, 'Unknown')).toBe('Unknown');
    expect(formatModelFileSize(NaN, 'Unknown')).toBe('Unknown');
    expect(formatModelFileSize(0, 'Unknown')).toBe('Unknown');
    expect(formatModelFileSize(-10, 'Unknown')).toBe('Unknown');
  });

  it('sums projector artifact sizes only when storage should count them', () => {
    expect(getProjectorArtifactsSizeBytes([
      { size: 100.4 },
      { size: null },
      { size: 25 },
    ])).toBe(125);

    expect(getStoredProjectorArtifactsSizeBytes([
      { lifecycleStatus: 'downloaded', size: 100 },
      { lifecycleStatus: 'active', size: 50 },
      { lifecycleStatus: 'available', size: 999 },
      { lifecycleStatus: 'failed', size: 999 },
    ])).toBe(150);
  });

  it('uses a memory-only fallback for stored projectors with unknown size', () => {
    const projectorCandidates = [
      { id: 'known', lifecycleStatus: 'downloaded' as const, localPath: 'known.gguf', size: 100 },
      { id: 'unknown', lifecycleStatus: 'active' as const, localPath: 'unknown.gguf', size: null },
      { id: 'available', lifecycleStatus: 'available' as const, localPath: 'available.gguf', size: null },
    ];

    expect(getStoredProjectorArtifactsSizeBytes(projectorCandidates)).toBe(100);
    expect(getStoredProjectorMemoryFitSizeBytes(projectorCandidates)).toBe(
      100 + UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES,
    );
    expect(getModelStoredMemoryFitSizeBytes({
      size: 1_000,
      projectorCandidates: projectorCandidates.map((projector) => ({
        ...projector,
        ownerModelId: 'model-a',
        repoId: 'org/repo',
        fileName: projector.localPath,
        downloadUrl: `https://example.com/${projector.localPath}`,
        matchStatus: 'matched' as const,
      })),
    })).toBe(1_100 + UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES);
  });

  it('counts each local file once across the main model, adapters, codecs, and projector aliases', () => {
    const projector = {
      id: 'projector', ownerModelId: 'model', repoId: 'org/repo', fileName: 'image.gguf',
      downloadUrl: 'https://example.com/image.gguf', size: 200, localPath: 'image.gguf',
      lifecycleStatus: 'downloaded' as const, matchStatus: 'matched' as const,
    };
    const codec = {
      id: 'codec', kind: 'tts_codec' as const, requiredFor: ['audio' as const],
      remoteFileName: 'codec.gguf', downloadUrl: 'https://example.com/codec.gguf',
      sizeBytes: 300, localPath: 'codec.gguf', installState: 'installed' as const,
    };
    const model = {
      size: 1_000, localPath: 'chat.gguf', projectorCandidates: [projector],
      artifacts: [
        codec,
        { ...codec, id: 'other-reference' },
        { ...codec, id: 'projector-copy', kind: 'multimodal_projector' as const, localPath: 'image.gguf', sizeBytes: 200 },
        { ...codec, id: 'main', kind: 'main_model' as const, localPath: 'chat.gguf', sizeBytes: 1_000 },
        { ...codec, id: 'remote', localPath: 'remote.gguf', installState: 'remote' as const },
        { ...codec, id: 'lora', kind: 'lora_adapter' as const, localPath: 'adapter.gguf', sizeBytes: 35 },
      ],
    };
    const other = { size: 800, localPath: 'voice.gguf', artifacts: [codec] };
    expect(getModelStoredArtifactsSizeBytes(model)).toBe(1_535);
    expect(getModelStoredArtifactsSizeBytes(other)).toBe(1_100);
    const shared = { countedFiles: new Set<string>() };
    expect(getModelStoredArtifactsSizeBytes(other, shared) + getModelStoredArtifactsSizeBytes(model, shared)).toBe(2_335);
  });

  it('includes downloaded projector artifacts in stored model artifact totals', () => {
    expect(getModelStoredArtifactsSizeBytes({
      size: 1_000,
      projectorCandidates: [
        {
          id: 'projector-a',
          ownerModelId: 'model-a',
          repoId: 'org/repo',
          fileName: 'projector-a.gguf',
          downloadUrl: 'https://example.com/projector-a.gguf',
          size: 250,
          lifecycleStatus: 'downloaded',
          matchStatus: 'matched',
        },
        {
          id: 'projector-b',
          ownerModelId: 'model-a',
          repoId: 'org/repo',
          fileName: 'projector-b.gguf',
          downloadUrl: 'https://example.com/projector-b.gguf',
          size: 500,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        },
      ],
    })).toBe(1_250);
  });

  it('uses the selected or matched projector size for display and memory-fit totals', () => {
    const projectorCandidates = [
      {
        id: 'projector-a',
        ownerModelId: 'model-a',
        repoId: 'org/repo',
        fileName: 'projector-a.gguf',
        downloadUrl: 'https://example.com/projector-a.gguf',
        size: 250,
        lifecycleStatus: 'available' as const,
        matchStatus: 'matched' as const,
      },
      {
        id: 'projector-b',
        ownerModelId: 'model-a',
        repoId: 'org/repo',
        fileName: 'projector-b.gguf',
        downloadUrl: 'https://example.com/projector-b.gguf',
        size: 500,
        lifecycleStatus: 'available' as const,
        matchStatus: 'ambiguous' as const,
      },
    ];

    expect(getProjectorMemoryFitSizeBytes(projectorCandidates)).toBe(250);
    expect(getModelDisplayArtifactSizeBytes({
      size: 1_000,
      projectorCandidates,
    })).toBe(1_250);
    expect(getProjectorMemoryFitSizeBytes(projectorCandidates, 'projector-b')).toBe(500);
    expect(getModelDisplayArtifactSizeBytes({
      size: 1_000,
      projectorCandidates,
      selectedProjectorId: 'projector-b',
    })).toBe(1_500);
  });

  it('scopes display projector size to the active variant and ignores stale selections from another variant', () => {
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      size: 1_000,
      activeVariantId: 'model.Q4_K_M.gguf',
      resolvedFileName: 'model.Q4_K_M.gguf',
      selectedProjectorId: 'projector-q8',
      variants: [
        {
          variantId: 'model.Q4_K_M.gguf',
          fileName: 'model.Q4_K_M.gguf',
          quantizationLabel: 'Q4_K_M',
          size: 1_000,
          selectedProjectorId: 'projector-q8',
        },
        {
          variantId: 'model.Q8_0.gguf',
          fileName: 'model.Q8_0.gguf',
          quantizationLabel: 'Q8_0',
          size: 2_000,
        },
      ],
      projectorCandidates: [
        {
          id: 'projector-q4',
          ownerModelId: 'model-a',
          ownerVariantId: 'model.Q4_K_M.gguf',
          repoId: 'org/repo',
          fileName: 'mmproj-q4.gguf',
          downloadUrl: 'https://example.com/mmproj-q4.gguf',
          size: 250,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        },
        {
          id: 'projector-q8',
          ownerModelId: 'model-a',
          ownerVariantId: 'model.Q8_0.gguf',
          repoId: 'org/repo',
          fileName: 'mmproj-q8.gguf',
          downloadUrl: 'https://example.com/mmproj-q8.gguf',
          size: 500,
          lifecycleStatus: 'available',
          matchStatus: 'user_selected',
        },
      ],
    };

    expect(getModelDisplaySelectedProjectorId(model)).toBeUndefined();
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_250);
  });

  it('shows only the audio-compatible projector and size for an active audio-only variant', () => {
    const audioProjector = {
      id: 'projector-audio',
      ownerModelId: 'model-a',
      ownerVariantId: 'audio-q4',
      repoId: 'org/model-a',
      fileName: 'mmproj-audio.gguf',
      downloadUrl: 'https://example.com/mmproj-audio.gguf',
      hfRevision: 'main',
      size: 200,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const visionProjector = {
      ...audioProjector,
      id: 'projector-vision',
      fileName: 'mmproj-vision.gguf',
      downloadUrl: 'https://example.com/mmproj-vision.gguf',
      size: 500,
      matchStatus: 'user_selected' as const,
    };
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      id: 'model-a',
      size: 1_000,
      activeVariantId: 'audio-q4',
      resolvedFileName: 'audio.Q4.gguf',
      selectedProjectorId: visionProjector.id,
      variants: [{
        variantId: 'audio-q4',
        fileName: 'audio.Q4.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1_000,
        chatModalities: ['text', 'audio'],
        projectorCandidates: [audioProjector, visionProjector],
      }],
      projectorCandidates: [audioProjector, visionProjector],
      artifacts: [
        {
          id: audioProjector.id,
          kind: 'multimodal_projector',
          requiredFor: ['audio'],
          hfRevision: 'main',
          remoteFileName: audioProjector.fileName,
          downloadUrl: audioProjector.downloadUrl,
          sizeBytes: audioProjector.size,
          installState: 'remote',
        },
        {
          id: visionProjector.id,
          kind: 'multimodal_projector',
          requiredFor: ['image'],
          hfRevision: 'main',
          remoteFileName: visionProjector.fileName,
          downloadUrl: visionProjector.downloadUrl,
          sizeBytes: visionProjector.size,
          installState: 'remote',
        },
      ],
    };

    const canonicalAudioProjectorId = buildProjectorArtifactId({
      repoId: audioProjector.repoId,
      hfRevision: 'main',
      ownerVariantId: audioProjector.ownerVariantId,
      fileName: audioProjector.fileName,
    });
    expect(getModelDisplayProjectorCandidates(model)).toEqual([
      expect.objectContaining({
        ...audioProjector,
        id: canonicalAudioProjectorId,
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBeUndefined();
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_200);
  });

  it('reuses an immutable display-projector resolution and invalidates it for a new candidate snapshot', () => {
    const projector = {
      id: 'projector-vision',
      ownerModelId: 'org/model',
      repoId: 'org/model',
      fileName: 'mmproj-model-f16.gguf',
      downloadUrl: 'https://example.com/mmproj-model-f16.gguf',
      size: 250,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      id: 'org/model',
      size: 1_000,
      chatModalities: ['text', 'vision'],
      projectorCandidates: [projector],
      artifacts: [{
        id: projector.id,
        kind: 'multimodal_projector',
        requiredFor: ['image'],
        remoteFileName: projector.fileName,
        downloadUrl: projector.downloadUrl,
        sizeBytes: projector.size,
        installState: 'remote',
      }],
    };

    const firstResolution = getModelDisplayProjectorCandidates(model);
    expect(firstResolution).toBeDefined();
    expect(getModelDisplayProjectorCandidates(model)).toBe(firstResolution);

    model.projectorCandidates = [...(model.projectorCandidates ?? [])];
    const refreshedResolution = getModelDisplayProjectorCandidates(model);

    expect(refreshedResolution).not.toBe(firstResolution);
    expect(refreshedResolution).toEqual(firstResolution);
  });

  it('resolves activeVariantId when it contains the active variant filename alias', () => {
    const projector = {
      id: 'projector-audio',
      ownerModelId: 'model-a',
      ownerVariantId: 'audio-q4',
      repoId: 'org/model-a',
      fileName: 'mmproj-audio.gguf',
      downloadUrl: 'https://example.com/mmproj-audio.gguf',
      size: 250,
      lifecycleStatus: 'available' as const,
      matchStatus: 'user_selected' as const,
    };
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      id: 'model-a',
      size: 1_000,
      activeVariantId: 'audio.Q4.gguf',
      variants: [{
        variantId: 'audio-q4',
        fileName: 'audio.Q4.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1_000,
        selectedProjectorId: projector.id,
        projectorCandidates: [projector],
      }],
    };

    const canonicalProjectorId = buildProjectorArtifactId({
      repoId: projector.repoId,
      hfRevision: 'main',
      ownerVariantId: projector.ownerVariantId,
      fileName: projector.fileName,
    });
    expect(getModelDisplayProjectorCandidates(model)).toEqual([
      expect.objectContaining({
        ...projector,
        id: canonicalProjectorId,
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBe(canonicalProjectorId);
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_250);
  });

  it('uses fresh resolved variant aliases instead of a stale active id for display size', () => {
    const staleProjector = {
      id: 'projector-q4',
      ownerModelId: 'model-a',
      ownerVariantId: 'stale-active',
      repoId: 'org/model-a',
      fileName: 'mmproj-q4.gguf',
      downloadUrl: 'https://example.com/mmproj-q4.gguf',
      size: 250,
      lifecycleStatus: 'available' as const,
      matchStatus: 'user_selected' as const,
    };
    const freshProjector = {
      ...staleProjector,
      id: 'projector-q8',
      ownerVariantId: 'q8',
      fileName: 'mmproj-q8.gguf',
      downloadUrl: 'https://example.com/mmproj-q8.gguf',
      size: 500,
    };
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      id: 'model-a',
      size: 1_000,
      activeVariantId: 'stale-active',
      resolvedFileName: 'model.Q8.gguf',
      selectedProjectorId: staleProjector.id,
      variants: [
        {
          variantId: 'q4',
          fileName: 'model.Q4.gguf',
          quantizationLabel: 'Q4_K_M',
          size: 1_000,
        },
        {
          variantId: 'q8',
          fileName: 'model.Q8.gguf',
          quantizationLabel: 'Q8_0',
          size: 2_000,
          selectedProjectorId: freshProjector.id,
          projectorCandidates: [freshProjector],
        },
      ],
      projectorCandidates: [staleProjector, freshProjector],
    };

    const canonicalFreshProjectorId = buildProjectorArtifactId({
      repoId: freshProjector.repoId,
      hfRevision: 'main',
      ownerVariantId: freshProjector.ownerVariantId,
      fileName: freshProjector.fileName,
    });
    expect(getModelDisplayProjectorCandidates(model)).toEqual([
      expect.objectContaining({
        ...freshProjector,
        id: canonicalFreshProjectorId,
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBe(canonicalFreshProjectorId);
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(2_500);
  });

  it('keeps model-wide runtime and variant-owned catalog projectors in separate exact scopes', () => {
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      size: 1_000,
      activeVariantId: 'model.Q4_K_M.gguf',
      resolvedFileName: 'model.Q4_K_M.gguf',
      selectedProjectorId: 'runtime-projector-q4',
      variants: [
        {
          variantId: 'model.Q4_K_M.gguf',
          fileName: 'model.Q4_K_M.gguf',
          quantizationLabel: 'Q4_K_M',
          size: 1_000,
          projectorCandidates: [
            {
              id: 'variant-projector-q4',
              ownerModelId: 'model-a',
              ownerVariantId: 'model.Q4_K_M.gguf',
              repoId: 'org/repo',
              fileName: 'mmproj-q4.gguf',
              downloadUrl: 'https://example.com/mmproj-q4.gguf',
              size: 250,
              lifecycleStatus: 'available',
              matchStatus: 'matched',
            },
          ],
        },
      ],
      projectorCandidates: [
        {
          id: 'runtime-projector-q4',
          ownerModelId: 'model-a',
          repoId: 'org/repo',
          fileName: 'mmproj-q4.gguf',
          downloadUrl: 'https://example.com/mmproj-q4.gguf',
          size: 250,
          lifecycleStatus: 'downloaded',
          matchStatus: 'user_selected',
          matchReason: 'user_selected_projector',
          localPath: 'mmproj-q4.gguf',
          downloadProgress: 1,
        },
      ],
    };

    const displayProjectorCandidates = getModelDisplayProjectorCandidates(model);

    const modelWideProjectorId = buildProjectorArtifactId({
      repoId: 'org/repo',
      hfRevision: 'main',
      fileName: 'mmproj-q4.gguf',
    });
    const variantProjectorId = buildProjectorArtifactId({
      repoId: 'org/repo',
      hfRevision: 'main',
      ownerVariantId: 'model.Q4_K_M.gguf',
      fileName: 'mmproj-q4.gguf',
    });
    expect(displayProjectorCandidates).toEqual([
      expect.objectContaining({
        id: modelWideProjectorId,
        lifecycleStatus: 'downloaded',
        localPath: 'mmproj-q4.gguf',
        matchStatus: 'user_selected',
      }),
      expect.objectContaining({
        id: variantProjectorId,
        lifecycleStatus: 'available',
        ownerVariantId: 'model.Q4_K_M.gguf',
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBe(modelWideProjectorId);
    expect(getModelDisplaySelectedProjectorId(model, displayProjectorCandidates)).toBe(modelWideProjectorId);
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_250);
  });

  it('keeps a compatible selected model-wide projector beside active-variant candidates', () => {
    const variantProjector = {
      id: 'variant-projector-q4',
      ownerModelId: 'model-a',
      ownerVariantId: 'q4',
      repoId: 'org/model-a',
      fileName: 'mmproj-variant-q4.gguf',
      downloadUrl: 'https://example.com/mmproj-variant-q4.gguf',
      size: 250,
      lifecycleStatus: 'available' as const,
      matchStatus: 'matched' as const,
    };
    const modelWideProjector = {
      id: 'model-wide-projector',
      ownerModelId: 'model-a',
      repoId: 'org/model-a',
      fileName: 'mmproj-model-wide.gguf',
      downloadUrl: 'https://example.com/mmproj-model-wide.gguf',
      size: 500,
      lifecycleStatus: 'downloaded' as const,
      matchStatus: 'user_selected' as const,
      localPath: 'mmproj-model-wide.gguf',
    };
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      id: 'model-a',
      size: 1_000,
      activeVariantId: 'q4',
      resolvedFileName: 'model.Q4_K_M.gguf',
      selectedProjectorId: modelWideProjector.id,
      variants: [{
        variantId: 'q4',
        fileName: 'model.Q4_K_M.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1_000,
        chatModalities: ['text', 'vision'],
        projectorCandidates: [variantProjector],
      }],
      projectorCandidates: [modelWideProjector],
      artifacts: [{
        id: modelWideProjector.id,
        kind: 'multimodal_projector',
        requiredFor: ['image'],
        remoteFileName: modelWideProjector.fileName,
        downloadUrl: modelWideProjector.downloadUrl,
        sizeBytes: modelWideProjector.size,
        installState: 'installed',
        localPath: modelWideProjector.localPath,
      }],
    };

    const modelWideProjectorId = buildProjectorArtifactId({
      repoId: modelWideProjector.repoId,
      hfRevision: 'main',
      fileName: modelWideProjector.fileName,
    });
    const variantProjectorId = buildProjectorArtifactId({
      repoId: variantProjector.repoId,
      hfRevision: 'main',
      ownerVariantId: variantProjector.ownerVariantId,
      fileName: variantProjector.fileName,
    });
    expect(getModelDisplayProjectorCandidates(model)).toEqual([
      expect.objectContaining({
        ...modelWideProjector,
        id: modelWideProjectorId,
      }),
      expect.objectContaining({
        ...variantProjector,
        id: variantProjectorId,
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBe(modelWideProjectorId);
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_500);
  });

  it('enriches projector runtime state across active variant id and filename aliases', () => {
    const model: Parameters<typeof getModelDisplayArtifactSizeBytes>[0] = {
      size: 1_000,
      activeVariantId: 'q4',
      resolvedFileName: 'model.Q4_K_M.gguf',
      selectedProjectorId: 'runtime-projector-q4',
      variants: [{
        variantId: 'q4',
        fileName: 'model.Q4_K_M.gguf',
        quantizationLabel: 'Q4_K_M',
        size: 1_000,
        projectorCandidates: [{
          id: 'variant-projector-q4',
          ownerModelId: 'model-a',
          ownerVariantId: 'q4',
          repoId: 'org/repo',
          fileName: 'mmproj-q4.gguf',
          downloadUrl: 'https://example.com/mmproj-q4.gguf',
          size: 250,
          lifecycleStatus: 'available',
          matchStatus: 'matched',
        }],
      }],
      projectorCandidates: [{
        id: 'runtime-projector-q4',
        ownerModelId: 'model-a',
        ownerVariantId: 'model.Q4_K_M.gguf',
        repoId: 'org/repo',
        fileName: 'mmproj-q4.gguf',
        downloadUrl: 'https://example.com/mmproj-q4.gguf',
        size: 250,
        lifecycleStatus: 'downloaded',
        matchStatus: 'user_selected',
        matchReason: 'user_selected_projector',
        localPath: 'mmproj-q4.gguf',
        downloadProgress: 1,
      }],
    };

    const canonicalProjectorId = buildProjectorArtifactId({
      repoId: 'org/repo',
      hfRevision: 'main',
      ownerVariantId: 'q4',
      fileName: 'mmproj-q4.gguf',
    });
    expect(getModelDisplayProjectorCandidates(model)).toEqual([
      expect.objectContaining({
        id: canonicalProjectorId,
        lifecycleStatus: 'downloaded',
        localPath: 'mmproj-q4.gguf',
      }),
    ]);
    expect(getModelDisplaySelectedProjectorId(model)).toBe(canonicalProjectorId);
    expect(getModelDisplayArtifactSizeBytes(model)).toBe(1_250);
  });

  it('uses a conservative memory-only fallback for resolvable projectors with unknown size', () => {
    const projectorCandidates = [
      {
        id: 'projector-a',
        ownerModelId: 'model-a',
        repoId: 'org/repo',
        fileName: 'projector-a.gguf',
        downloadUrl: 'https://example.com/projector-a.gguf',
        size: null,
        lifecycleStatus: 'downloaded' as const,
        matchStatus: 'matched' as const,
        localPath: 'projector-a.gguf',
      },
    ];

    expect(getProjectorMemoryFitSizeBytes(projectorCandidates)).toBe(UNKNOWN_PROJECTOR_MEMORY_FIT_FALLBACK_BYTES);
    expect(getModelDisplayArtifactSizeBytes({
      size: 1_000,
      projectorCandidates,
    })).toBe(1_000);
  });
});

