import * as FileSystem from 'expo-file-system/legacy';
import {
  assertAudioDecoderAdmission,
  AUDIO_DECODER_FILE_RESERVE_PER_INPUT as fileReserve,
  AUDIO_DECODER_RESERVE_PER_INPUT as inlineReserve,
} from '../../src/services/AudioDecoderAdmission';
import { getFreshMemorySnapshot, type SystemMemorySnapshot } from '../../src/services/SystemMetricsService';
import { MAX_CHAT_AUDIO_ATTACHMENT_BYTES } from '../../src/utils/chatAttachments';
import { readMonoPcmLayout, readMonoPcmRate } from '../../src/utils/managedWav';
import type { LlmChatMessage, LlmInputAudioContentPart } from '../../src/types/chat';

jest.mock('../../src/services/SystemMetricsService', () => ({ getFreshMemorySnapshot: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(), readAsStringAsync: jest.fn(), EncodingType: { Base64: 'base64' },
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///files/',
}));
const memory = jest.mocked(getFreshMemorySnapshot);
const info = jest.mocked(FileSystem.getInfoAsync);
const mib = 1024 ** 2;
function snapshot(overrides: Partial<SystemMemorySnapshot> = {}): SystemMemorySnapshot {
  return { timestampMs: 1, platform: 'android', totalBytes: 8 * 1024 ** 3, availableBytes: 1024 * mib,
    freeBytes: 1024 * mib, usedBytes: 1024 * mib, appUsedBytes: 128 * mib,
    lowMemory: false, pressureLevel: 'normal', thresholdBytes: 0, ...overrides };
}
function messages(input: LlmInputAudioContentPart['input_audio'] = { format: 'wav', url: 'file:///managed/audio.wav' }, count = 1): LlmChatMessage[] {
  return [{ role: 'user', content: 'Transcribe the attachment.', contentParts:
    Array.from({ length: count }, () => ({ type: 'input_audio', input_audio: input })) }];
}
beforeEach(() => {
  jest.clearAllMocks();
  info.mockResolvedValue({ exists: true, isDirectory: false, size: 1024, uri: 'file:///managed/audio.wav', modificationTime: 1 });
  memory.mockResolvedValue(snapshot());
});
it('leaves text-only requests independent of audio memory and file probes', async () => {
  await assertAudioDecoderAdmission([{ role: 'user', content: 'Hello.' }], jest.fn());
  expect(memory).not.toHaveBeenCalled(); expect(info).not.toHaveBeenCalled();
});
it('admits the actual maximum file at the conservative memory boundary', async () => {
  info.mockResolvedValue({ exists: true, isDirectory: false, size: MAX_CHAT_AUDIO_ATTACHMENT_BYTES, uri: 'file:///managed/audio.wav', modificationTime: 1 });
  expect(fileReserve).toBe(210 * mib);
  memory.mockResolvedValue(snapshot({ availableBytes: fileReserve, freeBytes: fileReserve }));
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).resolves.toBeUndefined();
  expect(memory).toHaveBeenCalledWith(0); expect(info).toHaveBeenCalledWith('file:///managed/audio.wav');
});
it.each([
  null, snapshot({ lowMemory: true }), snapshot({ pressureLevel: 'critical' }),
  snapshot({ freeBytes: fileReserve - 1, reclaimableBytes: 4 * 1024 ** 3 }),
  snapshot({ availableBytes: fileReserve - 1 }),
  snapshot({ processAvailableBytes: fileReserve - 1 }),
  snapshot({ availableBytes: fileReserve, thresholdBytes: 1 }),
])('rejects unverified or insufficient decoder memory (%#)', async value => {
  memory.mockResolvedValue(value);
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
});
it('waits for Android file cache reclaim and requires a fresh strict pass', async () => {
  memory.mockResolvedValueOnce(snapshot({ freeBytes: 24 * mib }))
    .mockResolvedValueOnce(snapshot({ freeBytes: fileReserve }));
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).resolves.toBeUndefined();
  expect(memory.mock.calls).toEqual([[0], [0]]);
});
describe('short managed PCM input on Android', () => {
  const uri = 'file:///cache/audio-preparation/aa-bb.wav';
  const wav = messages({ format: 'wav', url: uri });
  const samples = 331766;
  const bytes = 44 + 2 * samples;
  const reserve = 64 * mib + 2 * bytes + 12 * (samples * 12 + 1);
  const file = { exists: true as const, isDirectory: false, uri, size: bytes, modificationTime: 1 };
  const read = jest.mocked(FileSystem.readAsStringAsync);
  let header: Buffer;

  beforeEach(() => {
    header = Buffer.alloc(46);
    header.writeUInt16LE(0x1234, 44); // First PCM sample is not part of the header.
    header.write('RIFF'); header.writeUInt32LE(bytes - 8, 4); header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
    header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
    header.write('data', 36); header.writeUInt32LE(bytes - 44, 40);
    info.mockResolvedValue(file);
    read.mockImplementation(async () => header.toString('base64'));
    memory.mockResolvedValue(snapshot({ freeBytes: reserve }));
  });

  it.each([uri, 'file:///files/chat-attachments/draft-12-abc123.wav'])(
    'accounts for the actual bounded PCM frames and encoded buffers in %s', async url => {
      await expect(assertAudioDecoderAdmission(messages({ format: 'wav', url }), jest.fn())).resolves.toBeUndefined();
      expect(read).toHaveBeenCalledWith(url, { encoding: 'base64', position: 0, length: 46 });
      expect(memory).toHaveBeenCalledTimes(1);
    });
  describe('imported PCM with an empty WAVEFORMATEX extension', () => {
    const imported = 'file:///files/chat-attachments/draft-12-abc123.wav';
    const clip = messages({ format: 'wav', url: imported });
    const size = 114_606; // 3.58 s at 16 kHz
    const bound = 75_586_408;
    const copied = { ...file, uri: imported, size };

    beforeEach(() => {
      header.writeUInt32LE(size - 8, 4);
      header.writeUInt32LE(18, 16);
      header.writeUInt16LE(0, 36);
      header.write('data', 38);
      header.writeUInt32LE(size - 46, 42);
      info.mockResolvedValue(copied);
      memory.mockResolvedValue(snapshot({ freeBytes: bound }));
    });

    it('counts the exact samples and resamples one byte under the limit, including video', async () => {
      expect(readMonoPcmLayout(header, size, true)).toEqual({ rate: 16_000, samples: 57_280 });
      expect(readMonoPcmRate(header, size)).toBeNull();
      const video = 72 * mib;
      memory.mockResolvedValueOnce(snapshot({ freeBytes: bound + video - 1 }))
        .mockResolvedValueOnce(snapshot({ freeBytes: bound + video }));
      await expect(assertAudioDecoderAdmission(clip, jest.fn(), video)).resolves.toBeUndefined();
      expect(read).toHaveBeenCalledTimes(2);
      expect(info).toHaveBeenCalledTimes(3);
      await expect(assertAudioDecoderAdmission(clip, jest.fn())).resolves.toBeUndefined();
      expect(memory).toHaveBeenCalledTimes(3);
    });
    it('rejects replacement even when memory would recover on retry', async () => {
      memory.mockResolvedValueOnce(snapshot({ freeBytes: bound - 1 }));
      info.mockResolvedValueOnce(copied).mockResolvedValueOnce(copied)
        .mockResolvedValueOnce({ ...copied, size: size + 2 });
      await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
      expect(memory).toHaveBeenCalledTimes(1);
    });
    it('limits the short clip path to 30 seconds, even with the extended header', async () => {
      const thirty = 46 + 2 * 16_000 * 30;
      for (const length of [thirty, thirty + 2]) {
        header.writeUInt32LE(length - 8, 4);
        header.writeUInt32LE(length - 46, 42);
        info.mockResolvedValue({ ...copied, size: length });
        memory.mockResolvedValueOnce(snapshot({ freeBytes: 150 * mib }));
        if (length === thirty) {
          await expect(assertAudioDecoderAdmission(clip, jest.fn())).resolves.toBeUndefined();
        } else {
          memory.mockResolvedValueOnce(null);
          await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
        }
      }
    });
    it.each([[4, 1], [16, 17], [16, 19], [20, 3], [36, 1], [37, 1], [38, 0], [42, 2]])(
      'requires the full budget with an invalid byte at %i (%i)', async (offset, value) => {
        header[offset] = value;
        memory.mockResolvedValueOnce(snapshot({ freeBytes: bound })).mockResolvedValueOnce(null);
        await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
      },
    );
    it('rejects trailing chunks, odd sizes and incomplete headers', () => {
      expect(readMonoPcmLayout(header.subarray(0, 45), size, true)).toBeNull();
      for (const length of [46, size - 1, size + 8]) {
        header.writeUInt32LE(length - 8, 4);
        header.writeUInt32LE(Math.min(length, size) - 46, 42);
        expect(readMonoPcmLayout(header, length, true)).toBeNull();
      }
    });
    it.each([45, 47, 48])('keeps the full budget when the file probe returns %i bytes', async length => {
      read.mockResolvedValue(Buffer.concat([header, Buffer.alloc(2)]).subarray(0, length).toString('base64'));
      memory.mockResolvedValueOnce(snapshot({ freeBytes: bound })).mockResolvedValueOnce(null);
      await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
    });
    it('does not extend the preparation format or discount process, pressure or repeated input limits', async () => {
      const insufficient = { code: 'audio_decoder_memory_insufficient' };
      memory.mockResolvedValueOnce(snapshot({ freeBytes: bound })).mockResolvedValueOnce(null);
      info.mockResolvedValue({ ...copied, uri });
      await expect(assertAudioDecoderAdmission(wav, jest.fn())).rejects.toMatchObject(insufficient);
      info.mockResolvedValue(copied);
      memory.mockResolvedValueOnce(snapshot({ freeBytes: bound, processAvailableBytes: fileReserve - 1 }))
        .mockResolvedValueOnce(snapshot({ freeBytes: bound, pressureLevel: 'warning' }));
      await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject(insufficient);
      await expect(assertAudioDecoderAdmission(clip, jest.fn())).rejects.toMatchObject(insufficient);
      await expect(assertAudioDecoderAdmission([...clip, ...clip], jest.fn())).rejects.toMatchObject(insufficient);
    });
  });

  it('keeps clip memory reserved through the managed WAV fast path and Android reclaim retry', async () => {
    const video = 72 * mib;
    memory.mockResolvedValueOnce(snapshot({ freeBytes: video + reserve - 1 }))
      .mockResolvedValueOnce(snapshot({ freeBytes: video + reserve }));
    await expect(assertAudioDecoderAdmission(wav, jest.fn(), video)).resolves.toBeUndefined();
    expect(memory.mock.calls).toEqual([[0], [0]]);
    expect(read).toHaveBeenCalledTimes(2);
    memory.mockResolvedValueOnce(snapshot({ freeBytes: video + reserve, processAvailableBytes: video + fileReserve - 1 }));
    await expect(assertAudioDecoderAdmission(wav, jest.fn(), video))
      .rejects.toMatchObject({ code: 'video_decoder_memory_insufficient' });
  });
  it('resamples below the exact bound and rejects a file modified during the wait', async () => {
    memory.mockResolvedValueOnce(snapshot({ freeBytes: reserve - 1 }));
    info.mockResolvedValueOnce(file).mockResolvedValueOnce(file).mockResolvedValueOnce({ ...file, modificationTime: 2 });
    await expect(assertAudioDecoderAdmission(wav, jest.fn())).rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('reports a missing attachment if the managed file disappears during validation', async () => {
    info.mockResolvedValueOnce(file).mockRejectedValueOnce(new Error('gone'));
    await expect(assertAudioDecoderAdmission(wav, jest.fn())).rejects.toMatchObject({ code: 'chat_attachment_missing' });
    expect(memory).not.toHaveBeenCalled();
  });
  it.each([4, 20, 22, 24, 28, 32, 34, 36, 40])('keeps the full reserve for an invalid header at %s', async offset => {
    header[offset] ^= 1;
    memory.mockResolvedValueOnce(snapshot({ freeBytes: reserve })).mockResolvedValueOnce(null);
    await expect(assertAudioDecoderAdmission(wav, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
  });
  it.each([
    { lowMemory: true }, { pressureLevel: 'warning' as const }, { platform: 'ios' as const },
    { processAvailableBytes: fileReserve - 1 }, { availableBytes: fileReserve, thresholdBytes: 1 },
  ])('never discounts process, OS or pressure limits (%#)', async limits => {
    memory.mockResolvedValue(snapshot({ freeBytes: reserve, ...limits }));
    await expect(assertAudioDecoderAdmission(wav, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
    expect(memory).toHaveBeenCalledTimes(1);
  });
  it('never discounts repeated inputs and respects cancellation after reading the header', async () => {
    await expect(assertAudioDecoderAdmission(messages({ url: uri, format: 'wav' }, 2), jest.fn()))
      .rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
    expect(read).not.toHaveBeenCalled();
    await expect(assertAudioDecoderAdmission(wav, () => {
      if (read.mock.calls.length) throw new Error('cancelled');
    })).rejects.toThrow('cancelled');
  });
});
it('bounds the Android wait even when normal pressure persists with too few free pages', async () => {
  jest.useFakeTimers();
  try {
    memory.mockResolvedValue(snapshot({ freeBytes: 32 * mib }));
    const result = expect(assertAudioDecoderAdmission(messages(), jest.fn()))
      .rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
    await jest.advanceTimersByTimeAsync(3000);
    await result;
    expect(memory).toHaveBeenCalledTimes(8);
  } finally {
    jest.useRealTimers();
  }
});
it('rechecks ownership before resampling memory and preserves cancellation', async () => {
  const cancelled = new Error('cancelled during reclaim');
  let checks = 0;
  memory.mockResolvedValueOnce(snapshot({ freeBytes: 24 * mib }));
  await expect(assertAudioDecoderAdmission(messages(), () => {
    if (memory.mock.calls.length && ++checks === 2) throw cancelled;
  })).rejects.toBe(cancelled);
  expect(memory).toHaveBeenCalledTimes(1);
});
it.each([
  { pressureLevel: 'warning' as const }, { platform: 'ios' as const },
  { processAvailableBytes: fileReserve - 1 }, { availableBytes: fileReserve - 1 },
])('never waits out pressure or another memory limit (%#)', async overrides => {
  memory.mockResolvedValueOnce(snapshot({ freeBytes: 24 * mib, ...overrides }));
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
  expect(memory).toHaveBeenCalledTimes(1);
});
it('fails closed when the fresh memory bridge rejects', async () => {
  memory.mockRejectedValueOnce(new Error('unavailable memory snapshot'));
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
});
it('charges repeated inputs independently instead of deduplicating decoder allocation by URL', async () => {
  memory.mockResolvedValue(snapshot({ freeBytes: 2 * fileReserve - 1 }));
  await expect(assertAudioDecoderAdmission(messages(undefined, 2), jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
  expect(info).toHaveBeenCalledTimes(2);
  memory.mockResolvedValue(snapshot({ freeBytes: 2 * fileReserve }));
  await expect(assertAudioDecoderAdmission(messages(undefined, 2), jest.fn())).resolves.toBeUndefined();
});
it('uses the file budget for a recording path but keeps the full inline budget in mixed history', async () => {
  const recorded = messages({ format: 'wav', url: '/managed/audio.wav' });
  const inline = messages({ format: 'mp3', data: 'data:audio/mpeg;base64,QUJD' });
  info.mockResolvedValue({ exists: true, isDirectory: false, size: 410944, uri: 'file:///managed/audio.wav', modificationTime: 1 });
  expect(inlineReserve).toBe(310 * mib);
  memory.mockResolvedValue(snapshot({ freeBytes: fileReserve }));
  await expect(assertAudioDecoderAdmission(recorded, jest.fn())).resolves.toBeUndefined();
  expect(info).toHaveBeenCalledWith('file:///managed/audio.wav');
  await expect(assertAudioDecoderAdmission(inline, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
  expect(memory).toHaveBeenCalledTimes(2);
  const history = [...recorded, ...inline];
  memory.mockResolvedValue(snapshot({ freeBytes: fileReserve + inlineReserve - 1 }));
  await expect(assertAudioDecoderAdmission(history, jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_memory_insufficient' });
  memory.mockResolvedValue(snapshot({ freeBytes: fileReserve + inlineReserve }));
  await expect(assertAudioDecoderAdmission(history, jest.fn())).resolves.toBeUndefined();
});
it('rejects actual oversized files before fetching memory', async () => {
  info.mockResolvedValue({ exists: true, isDirectory: false, size: MAX_CHAT_AUDIO_ATTACHMENT_BYTES + 1, uri: 'file:///managed/audio.wav', modificationTime: 1 });
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).rejects.toMatchObject({ code: 'audio_decoder_size_limit' });
  expect(memory).not.toHaveBeenCalled();
});
it.each([0, -1, 1.5, NaN, Infinity])('rejects malformed or empty actual size %s', async size => {
  info.mockResolvedValue({ exists: true, isDirectory: false, size, uri: 'file:///managed/audio.wav', modificationTime: 1 });
  await expect(assertAudioDecoderAdmission(messages(), jest.fn())).rejects.toMatchObject({ code: 'chat_attachment_missing' });
  expect(memory).not.toHaveBeenCalled();
});
it('bounds inline encoded data before native allocation without reading a fabricated file', async () => {
  const limit = 4 * Math.ceil(MAX_CHAT_AUDIO_ATTACHMENT_BYTES / 3);
  await expect(assertAudioDecoderAdmission(messages({ format: 'mp3', data: 'A'.repeat(limit + 4) }), jest.fn()))
    .rejects.toMatchObject({ code: 'audio_decoder_size_limit' });
  expect(info).not.toHaveBeenCalled(); expect(memory).not.toHaveBeenCalled();
  await expect(assertAudioDecoderAdmission(messages({ format: 'mp3', data: 'QUJD' }), jest.fn())).resolves.toBeUndefined();
});
it('checks decoded bytes at the final base64 quartet even with a data URI prefix', async () => {
  const prefix = 'data:audio/wav;base64,' + 'A'.repeat(4 * Math.floor(MAX_CHAT_AUDIO_ATTACHMENT_BYTES / 3));
  for (const suffix of ['AAA=', 'AAAA']) {
    await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data: prefix + suffix }), jest.fn()))
      .rejects.toMatchObject({ code: 'audio_decoder_size_limit' });
  }
  expect(memory).not.toHaveBeenCalled();
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data: prefix + 'AA==' }), jest.fn())).resolves.toBeUndefined();
});
it.each(['A', 'AA=', 'AA=A', '===', 'data:audio/wav;base64,', 'file:///managed/audio.wav'])('rejects malformed audio data %s', async data => {
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data }), jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
  expect(info).not.toHaveBeenCalled(); expect(memory).not.toHaveBeenCalled();
});
it.each([
  ['QUJD', '/managed/audio.wav'], ['QUJD', ' '], [' ', '/managed/audio.wav'],
])('rejects conflicting raw data and URL before the bridge can prefer a different source (%#)', async (data, url) => {
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data, url }), jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
  expect(info).not.toHaveBeenCalled(); expect(memory).not.toHaveBeenCalled();
});
it('checks the original inline size before stripping whitespace', async () => {
  const data = 'QUJD' + ' '.repeat(4 * Math.ceil(MAX_CHAT_AUDIO_ATTACHMENT_BYTES / 3));
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data }), jest.fn()))
    .rejects.toMatchObject({ code: 'audio_decoder_size_limit' });
  expect(memory).not.toHaveBeenCalled();
});
it.each(['file:///Pocket%20AI/audio.wav', '/Pocket%20AI/audio.wav'])('preserves URI-escaped spaces for the file probe %s', async url => {
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', url }), jest.fn())).resolves.toBeUndefined();
  expect(info).toHaveBeenCalledWith('file:///Pocket%20AI/audio.wav');
});
it.each([
  'https://example.com/audio.wav', 'content://unmanaged/audio', 'file://host/audio.wav',
  'file://data:audio/wav;base64,QUJD', 'file:////host/audio.wav', '/managed/../audio.wav',
  '/managed/audio.wav?other', '/managed/encoded%2Faudio.wav', '/managed/audio.wav\0extra',
])('rejects a nonlocal or ambiguous decoder source %s', async url => {
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', url }), jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_unsupported_type' });
  expect(info).not.toHaveBeenCalled(); expect(memory).not.toHaveBeenCalled();
});
it('rejects empty audio without silently removing the part', async () => {
  await expect(assertAudioDecoderAdmission(messages({ format: 'wav', data: ' ', url: '' }), jest.fn()))
    .rejects.toMatchObject({ code: 'chat_attachment_corrupt' });
});
it.each(['file', 'memory'] as const)('rechecks ownership after the %s await and preserves cancellation', async boundary => {
  let active = true;
  const cancelled = new Error('cancelled owner');
  const assertCurrent = () => { if (!active) throw cancelled; };
  if (boundary === 'file') info.mockImplementationOnce(async () => { active = false; return { exists: true, isDirectory: false, size: 1, uri: 'file:///managed/audio.wav', modificationTime: 1 }; });
  else memory.mockImplementationOnce(async () => { active = false; return snapshot(); });
  await expect(assertAudioDecoderAdmission(messages(), assertCurrent)).rejects.toBe(cancelled);
  if (boundary === 'file') expect(memory).not.toHaveBeenCalled();
});
