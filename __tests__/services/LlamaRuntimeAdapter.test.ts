import { initLlama, releaseAllLlama, type LlamaContext } from 'llama.rn';
import {
  getFormattedChatFromContext,
  getMultimodalSupportFromContext,
  initLlamaContext,
  initMultimodalOnContext,
  normalizeBackendDeviceInfoList,
  normalizeCompletionResult,
  normalizeLlamaMessages,
  releaseLlamaContext,
  releaseMultimodalFromContext,
  runCompletionOnContext,
} from '../../src/services/LlamaRuntimeAdapter';

function createContext(overrides: Record<string, unknown>): LlamaContext {
  return overrides as unknown as LlamaContext;
}

describe('LlamaRuntimeAdapter', () => {
  it('releases a captured context without affecting newer llama contexts', async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    const releaseAllLlamaMock = releaseAllLlama as jest.Mock;
    releaseAllLlamaMock.mockClear();

    await expect(releaseLlamaContext(createContext({ release }))).resolves.toBeUndefined();

    expect(release).toHaveBeenCalledTimes(1);
    expect(releaseAllLlamaMock).not.toHaveBeenCalled();
  });

  it('awaits the global fallback for legacy contexts without release support', async () => {
    const releaseAllLlamaMock = releaseAllLlama as jest.Mock;
    releaseAllLlamaMock.mockClear();
    releaseAllLlamaMock.mockResolvedValueOnce(undefined);

    await expect(releaseLlamaContext(createContext({}))).resolves.toBeUndefined();

    expect(releaseAllLlamaMock).toHaveBeenCalledTimes(1);
  });

  it('forces the disabled prompt state cache profile for every native init caller', async () => {
    const onProgress = jest.fn();
    const initLlamaMock = initLlama as jest.Mock;
    initLlamaMock.mockClear();

    await expect(initLlamaContext(
      { model: 'model.gguf' },
      onProgress,
    )).resolves.toBeUndefined();
    await expect(initLlamaContext({
      model: 'recurrent-model.gguf',
      n_parallel: 2,
      state_cache_budget_mb: 64,
      state_cache_max_checkpoints: 4,
    })).resolves.toBeUndefined();

    expect(initLlamaMock).toHaveBeenNthCalledWith(1, {
      model: 'model.gguf',
      state_cache_budget_mb: 0,
      state_cache_max_checkpoints: 8,
      n_parallel: 1,
    }, onProgress);
    expect(initLlamaMock).toHaveBeenNthCalledWith(2, {
      model: 'recurrent-model.gguf',
      state_cache_budget_mb: 0,
      state_cache_max_checkpoints: 8,
      n_parallel: 2,
    }, undefined);
  });

  it('preserves an explicit single slot while enforcing the disabled cache profile', async () => {
    const initLlamaMock = initLlama as jest.Mock;
    initLlamaMock.mockClear();
    await initLlamaContext({ model: 'model.gguf', n_parallel: 1,
      state_cache_budget_mb: 128, state_cache_max_checkpoints: 1 });
    expect(initLlamaMock).toHaveBeenCalledWith({ model: 'model.gguf', n_parallel: 1,
      state_cache_budget_mb: 0, state_cache_max_checkpoints: 8 }, undefined);
  });

  it.each([0, -1, 3, 8, 1.5, NaN, Infinity])('rejects unsupported slot count %s before native initialization', async n_parallel => {
    const initLlamaMock = initLlama as jest.Mock;
    initLlamaMock.mockClear();
    await expect(initLlamaContext({ model: 'model.gguf', n_parallel })).rejects.toThrow();
    expect(initLlamaMock).not.toHaveBeenCalled();
  });

  it('normalizes formatted chat payloads from llama.rn', async () => {
    const getFormattedChat = jest.fn().mockResolvedValue({
      type: ' jinja ',
      prompt: 'Formatted prompt',
      media_paths: ['/tmp/image.png'],
      additional_stops: [' </s> ', '<|done|>', ''],
      thinking_start_tag: '<think>',
      thinking_end_tag: '</think>',
      thinking_forced_open: false,
    });
    const context = createContext({ getFormattedChat });

    const result = await getFormattedChatFromContext({
      context,
      messages: [{ role: 'user', content: 'Hello' }],
      options: {
        enable_thinking: true,
        reasoning_format: 'auto',
      },
    });

    expect(getFormattedChat).toHaveBeenCalledWith(
      [{ role: 'user', content: 'Hello' }],
      null,
      expect.objectContaining({
        enable_thinking: true,
        reasoning_format: 'auto',
      }),
    );
    expect(result).toEqual(expect.objectContaining({
      type: 'jinja',
      prompt: 'Formatted prompt',
      has_media: true,
      media_paths: ['/tmp/image.png'],
      additional_stops: [' </s> ', '<|done|>', ''],
      thinking_start_tag: '<think>',
      thinking_end_tag: '</think>',
      thinking_forced_open: false,
    }));
  });

  it('rejects malformed formatted chat payloads before engine code uses them', async () => {
    const context = createContext({
      getFormattedChat: jest.fn().mockResolvedValue({ additional_stops: ['</s>'] }),
    });

    await expect(getFormattedChatFromContext({
      context,
      messages: [{ role: 'user', content: 'Hello' }],
    })).rejects.toThrow('prompt must be a string');
  });

  it('normalizes token callbacks and validates completion results', async () => {
    const completion = jest.fn(async (_params, onToken) => {
      onToken?.({
        content: 'visible',
        reasoning_content: 'reason',
        accumulated_text: 'visible',
      });
      return { text: 'done' };
    });
    const context = createContext({ completion });
    const onToken = jest.fn();

    await expect(runCompletionOnContext({
      context,
      params: {
        messages: [{ role: 'user', content: 'Hello' }],
        n_predict: 8,
      },
      onToken,
    })).resolves.toEqual({ text: 'done' });

    expect(onToken).toHaveBeenCalledWith({
      token: '',
      content: 'visible',
      reasoning_content: 'reason',
      accumulated_text: 'visible',
    });
  });

  it('rejects invalid completion result scalar fields', () => {
    expect(() => normalizeCompletionResult({ text: 123 })).toThrow('text must be a string');
    expect(() => normalizeCompletionResult({ content: 123 })).toThrow(
      'content must be a string or null',
    );
  });

  it('preserves explicit completion empty strings and null clears', () => {
    expect(normalizeCompletionResult({
      text: 'stale raw text',
      content: '',
      reasoning_content: null,
    })).toEqual({
      text: 'stale raw text',
      content: '',
      reasoning_content: null,
    });
  });

  it('restores bridge-omitted parsed empty fields as authoritative clears', () => {
    expect(normalizeCompletionResult({
      text: '<think>Plan</think>',
      reasoning_content: 'Plan',
      accumulated_text: '<think>Plan</think>',
    })).toEqual({
      text: '<think>Plan</think>',
      content: null,
      reasoning_content: 'Plan',
      accumulated_text: '<think>Plan</think>',
    });

    expect(normalizeCompletionResult({
      text: 'raw tool call',
      tool_calls: [{
        type: 'function',
        function: { name: 'lookup', arguments: '{}' },
      }],
    })).toEqual({
      text: 'raw tool call',
      content: null,
      reasoning_content: null,
      tool_calls: [{
        type: 'function',
        function: { name: 'lookup', arguments: '{}' },
      }],
    });
  });

  it('does not use explicit empty fields to invent a clear for an absent sibling field', () => {
    expect(normalizeCompletionResult({ text: 'raw answer', content: '' })).toEqual({
      text: 'raw answer',
      content: '',
    });
    expect(normalizeCompletionResult({ text: 'raw answer', reasoning_content: '' })).toEqual({
      text: 'raw answer',
      reasoning_content: '',
    });
  });

  it('keeps parsed fields absent when the bridge exposes only raw text', () => {
    const result = normalizeCompletionResult({ text: '<think>Plan</think>Answer' });

    expect(result).toEqual({ text: '<think>Plan</think>Answer' });
    expect(result).not.toHaveProperty('content');
    expect(result).not.toHaveProperty('reasoning_content');
  });

  it('rejects malformed token callback scalar fields', async () => {
    const context = createContext({
      completion: jest.fn(async (_params, onToken) => {
        onToken?.({ token: 123 });
        return { text: 'unreachable' };
      }),
    });

    await expect(runCompletionOnContext({
      context,
      params: {
        messages: [{ role: 'user', content: 'Hello' }],
      },
      onToken: jest.fn(),
    })).rejects.toThrow('token must be a string');
  });

  it('normalizes backend device discovery results', () => {
    expect(normalizeBackendDeviceInfoList([
      {
        backend: ' OpenCL ',
        type: ' gpu ',
        deviceName: ' Adreno ',
        maxMemorySize: 1024,
        metadata: { vendor: 'qualcomm' },
      },
      {
        backend: 'HTP',
        type: 'gpu',
        deviceName: '',
        maxMemorySize: 1024,
      },
      'bad',
      null,
    ])).toEqual([
      {
        backend: 'OpenCL',
        type: 'gpu',
        deviceName: 'Adreno',
        maxMemorySize: 1024,
        metadata: { vendor: 'qualcomm' },
      },
    ]);
  });

  it('keeps empty string message content as a valid native chat message', () => {
    expect(normalizeLlamaMessages([{ role: 'user', content: '' }])).toEqual([
      { role: 'user', content: '' },
    ]);
  });

  it('normalizes user media paths into llama.rn image content parts', () => {
    expect(normalizeLlamaMessages([
      { role: 'user', content: 'Describe this', mediaPaths: [' /document/image.jpg ', ''] },
      { role: 'assistant', content: 'Sure' },
    ])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Describe this' },
          { type: 'image_url', image_url: { url: '/document/image.jpg' } },
        ],
      },
      { role: 'assistant', content: 'Sure' },
    ]);
  });

  it('normalizes structured image and audio content parts for user messages', () => {
    expect(normalizeLlamaMessages([
      {
        role: 'user',
        content: 'Use these attachments',
        contentParts: [
          { type: 'image_url', image_url: { url: ' file:///document/image.jpg ' } },
          { type: 'input_audio', input_audio: { format: 'wav', url: ' file:///document/audio.wav ' } },
          { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///Pocket%20AI/audio.wav' } },
          { type: 'input_audio', input_audio: { format: 'mp3', data: 'QUJD' } },
          { type: 'input_audio', input_audio: { format: 'wav', data: 'data:audio/wav;base64,REVG' } },
        ],
      },
    ])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Use these attachments' },
          { type: 'image_url', image_url: { url: 'file:///document/image.jpg' } },
          { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
          { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///Pocket AI/audio.wav' } },
          { type: 'input_audio', input_audio: { format: 'mp3', data: 'data:audio/mpeg;base64,QUJD' } },
          { type: 'input_audio', input_audio: { format: 'wav', data: 'data:audio/wav;base64,REVG' } },
        ],
      },
    ]);
  });

  it('keeps message text before structured text content parts', () => {
    expect(normalizeLlamaMessages([
      {
        role: 'user',
        content: 'Summarize the attachment',
        contentParts: [
          { type: 'text', text: 'Document attachment text\n\nQuarterly notes' },
        ],
      },
    ])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Summarize the attachment' },
          { type: 'text', text: 'Document attachment text\n\nQuarterly notes' },
        ],
      },
    ]);
  });

  it('does not duplicate message text already represented as a structured text part', () => {
    expect(normalizeLlamaMessages([
      {
        role: 'user',
        content: 'Already structured',
        contentParts: [
          { type: 'text', text: ' Already structured ' },
        ],
      },
    ])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: ' Already structured ' },
        ],
      },
    ]);
  });

  it('rejects malformed structured audio content parts before native calls', () => {
    expect(() => normalizeLlamaMessages([
      {
        role: 'user',
        content: 'Listen',
        contentParts: [
          { type: 'input_audio', input_audio: { format: 'aac', url: 'file:///document/audio.aac' } } as never,
        ],
      },
    ])).toThrow('input_audio.format must be wav or mp3');

    expect(() => normalizeLlamaMessages([
      {
        role: 'user',
        content: 'Listen',
        contentParts: [
          { type: 'input_audio', input_audio: { format: 'wav' } },
        ],
      },
    ])).toThrow('must include exactly one of url or data');
  });

  it('rejects media content parts on non-user messages', () => {
    expect(() => normalizeLlamaMessages([
      {
        role: 'assistant',
        content: 'No media here',
        contentParts: [
          { type: 'image_url', image_url: { url: 'file:///document/image.jpg' } },
        ],
      },
    ])).toThrow('media contentParts are only supported for user messages');
  });

  it('normalizes completion messages before calling the native runtime', async () => {
    const completion = jest.fn().mockResolvedValue({ text: 'done' });
    const context = createContext({ completion });

    await runCompletionOnContext({
      context,
      params: {
        messages: [{ role: 'user', content: 'Describe', mediaPaths: ['/document/image.jpg'] }] as never,
        n_predict: 8,
      },
    });

    expect(completion).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Describe' },
            { type: 'image_url', image_url: { url: '/document/image.jpg' } },
          ],
        }],
      }),
      undefined,
    );
  });

  it('normalizes structured completion content before calling the native runtime', async () => {
    const completion = jest.fn().mockResolvedValue({ text: 'done' });
    const context = createContext({ completion });

    await runCompletionOnContext({
      context,
      params: {
        messages: [{
          role: 'user',
          content: 'Transcribe this',
          contentParts: [
            { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
          ],
        }] as never,
        n_predict: 8,
      },
    });

    expect(completion).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe this' },
            { type: 'input_audio', input_audio: { format: 'wav', url: 'file:///document/audio.wav' } },
          ],
        }],
      }),
      undefined,
    );
  });

  it('wraps llama.rn multimodal lifecycle helpers with feature checks', async () => {
    const initMultimodal = jest.fn().mockResolvedValue(true);
    const getMultimodalSupport = jest.fn().mockResolvedValue({ vision: true, audio: false });
    const releaseMultimodal = jest.fn().mockResolvedValue(undefined);
    const context = createContext({
      initMultimodal,
      getMultimodalSupport,
      releaseMultimodal,
    });

    await expect(initMultimodalOnContext({
      context,
      path: 'file:///document/mmproj.gguf',
      useGpu: false,
      imageMinTokens: 256,
      imageMaxTokens: 512,
    })).resolves.toBe(true);
    await expect(getMultimodalSupportFromContext(context)).resolves.toEqual({
      vision: true,
      audio: false,
    });
    await expect(releaseMultimodalFromContext(context)).resolves.toBeUndefined();

    expect(initMultimodal).toHaveBeenCalledWith({
      path: 'file:///document/mmproj.gguf',
      use_gpu: false,
      image_min_tokens: 256,
      image_max_tokens: 512,
    });
    expect(releaseMultimodal).toHaveBeenCalledTimes(1);
  });

  it('omits native multimodal image token overrides when they are not provided', async () => {
    const initMultimodal = jest.fn().mockResolvedValue(true);
    const context = createContext({ initMultimodal });

    await expect(initMultimodalOnContext({
      context,
      path: 'file:///document/mmproj.gguf',
      useGpu: true,
    })).resolves.toBe(true);

    expect(initMultimodal).toHaveBeenCalledWith({
      path: 'file:///document/mmproj.gguf',
      use_gpu: true,
    });
  });

  it('rejects unsupported chat roles before calling the native formatter', () => {
    expect(() => normalizeLlamaMessages([
      { role: 'unsupported' as never, content: 'Nope' },
    ])).toThrow('unsupported role');
  });
});


describe('tool protocol message bridge', () => {
  const call = { id: 'run-1-0', type: 'function' as const, function: { name: 'calculate', arguments: '{"expression":"2+2"}' } };
  it('preserves empty assistant proposals and explicitly linked tool results', () => {
    const messages = [
      { role: 'assistant' as const, content: '', tool_calls: [call] },
      { role: 'tool' as const, content: '{"value":4}', tool_call_id: call.id },
    ];
    expect(normalizeLlamaMessages(messages)).toEqual(messages);
  });
  it('preserves protocol fields in the typed content mapping', () => {
    expect(normalizeLlamaMessages([{ role: 'assistant', content: '', tool_calls: [call],
      contentParts: [{ type: 'text', text: '' }],
    }])[0]).toMatchObject({ tool_calls: [call], content: [{ type: 'text', text: '' }] });
  });
  it('rejects invalid roles and missing identity before native dispatch', () => {
    expect(() => normalizeLlamaMessages([{ role: 'user', content: '', tool_calls: [call] }])).toThrow('invalid assistant tool calls');
    expect(() => normalizeLlamaMessages([{ role: 'tool', content: '4' }])).toThrow('missing tool call ID');
    expect(() => normalizeLlamaMessages([{ role: 'assistant', content: '', tool_calls: [{ ...call, id: '' }] }])).toThrow('invalid assistant tool calls');
    expect(() => normalizeLlamaMessages([{ role: 'assistant', content: '', tool_call_id: call.id }])).toThrow('requires tool role');
  });
});
