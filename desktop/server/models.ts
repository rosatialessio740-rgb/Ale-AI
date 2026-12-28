import type { ModelSettings, ModelStatus, OllamaPreset } from '../shared/types';
import { AleError, errorMessage } from './errors';

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelAvailability {
  ok: boolean;
  provider: string;
  model: string;
  detail: string;
  models: string[];
  selectedInstalled: boolean;
}

export interface ModelClient {
  available(): Promise<ModelAvailability>;
  complete(messages: ModelMessage[], signal?: AbortSignal): Promise<string>;
  stream(messages: ModelMessage[], signal?: AbortSignal): AsyncIterable<string>;
}

export const OLLAMA_PRESETS: OllamaPreset[] = [
  {
    id: 'qwen2.5:7b',
    label: 'Qwen 2.5 7B',
    detail:
      'Recommended default for Windows 11 with 16 GB RAM and a GTX 1070 Ti (8 GB). Pull the Q4_K_M quant. num_gpu 28 keeps most layers on the GPU; lower it if Ollama reports out of memory.',
    numCtx: 8192,
    numGpu: 28,
  },
  {
    id: 'llama3.1:8b',
    label: 'Llama 3.1 8B',
    detail:
      'Strong general model. Q4_K_M fits an 8 GB card with num_gpu around 24. Drop the context size to 4096 if replies stall.',
    numCtx: 8192,
    numGpu: 24,
  },
  {
    id: 'gemma2:9b',
    label: 'Gemma 2 9B',
    detail: 'Higher quality and tighter on 8 GB of VRAM. Prefer Q4_K_M, context 4096, and num_gpu 20.',
    numCtx: 4096,
    numGpu: 20,
  },
];

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  provider: 'ollama',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5:7b',
  ollamaNumCtx: 8192,
  ollamaNumGpu: 28,
  openaiBaseUrl: 'https://api.openai.com',
  openaiModel: 'gpt-4o-mini',
  anthropicModel: 'claude-sonnet-4-5',
  geminiModel: 'gemini-2.0-flash',
  temperature: 0.7,
  whisperUrl: '',
};

export function parseOllamaLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return '';
  const json = JSON.parse(trimmed) as { message?: { content?: string }; error?: string; response?: string };
  if (json.error) throw new AleError('MODEL_ERROR', json.error, 502);
  return json.message?.content ?? json.response ?? '';
}

export function parseOpenAiData(data: string): string {
  const trimmed = data.trim();
  if (!trimmed || trimmed === '[DONE]') return '';
  const json = JSON.parse(trimmed) as { choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }> };
  return json.choices?.[0]?.delta?.content ?? json.choices?.[0]?.message?.content ?? '';
}

export function parseAnthropicData(data: string): string {
  const trimmed = data.trim();
  if (!trimmed) return '';
  const json = JSON.parse(trimmed) as { type?: string; delta?: { text?: string }; error?: { message?: string } };
  if (json.type === 'error') throw new AleError('MODEL_ERROR', json.error?.message ?? 'Anthropic request failed.', 502);
  if (json.type === 'content_block_delta') return json.delta?.text ?? '';
  return '';
}

export function parseGeminiData(data: string): string {
  const trimmed = data.trim();
  if (!trimmed) return '';
  const json = JSON.parse(trimmed) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    error?: { message?: string };
  };
  if (json.error?.message) throw new AleError('MODEL_ERROR', json.error.message, 502);
  return json.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
}

export class LiveModelClient implements ModelClient {
  constructor(
    private readonly settings: () => ModelSettings,
    private readonly secret: (name: string) => string | null,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async available(): Promise<ModelAvailability> {
    const settings = this.settings();
    if (settings.provider === 'ollama') return this.ollamaHealth(settings);
    const keyName = keyFor(settings.provider);
    const hasKey = Boolean(this.secret(keyName));
    return {
      ok: hasKey,
      provider: settings.provider,
      model: modelName(settings),
      detail: hasKey
        ? `${settings.provider} is configured.`
        : `Add a ${settings.provider} API key in Settings. Nothing is sent until you do.`,
      models: [],
      selectedInstalled: hasKey,
    };
  }

  async complete(messages: ModelMessage[], signal?: AbortSignal): Promise<string> {
    let text = '';
    for await (const token of this.stream(messages, signal)) text += token;
    return text;
  }

  async *stream(messages: ModelMessage[], signal?: AbortSignal): AsyncIterable<string> {
    const settings = this.settings();
    if (settings.provider === 'ollama') {
      yield* this.streamOllama(settings, messages, signal);
      return;
    }
    if (settings.provider === 'openai') {
      yield* this.streamOpenAi(settings, messages, signal);
      return;
    }
    if (settings.provider === 'anthropic') {
      yield* this.streamAnthropic(settings, messages, signal);
      return;
    }
    yield* this.streamGemini(settings, messages, signal);
  }

  private async ollamaHealth(settings: ModelSettings): Promise<ModelAvailability> {
    try {
      const response = await this.fetchImpl(`${trimSlash(settings.ollamaUrl)}/api/tags`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) {
        return offline(settings, `Ollama answered with HTTP ${response.status}.`);
      }
      const body = (await response.json()) as { models?: Array<{ name?: string }> };
      const models = (body.models ?? []).map((item) => item.name ?? '').filter(Boolean);
      const selectedInstalled = models.some(
        (name) => name === settings.ollamaModel || name.startsWith(`${settings.ollamaModel}:`) || name.startsWith(settings.ollamaModel),
      );
      return {
        ok: true,
        provider: 'ollama',
        model: settings.ollamaModel,
        detail: selectedInstalled
          ? `Ollama is running with ${settings.ollamaModel}.`
          : `Ollama is running, but ${settings.ollamaModel} is not installed. Run: ollama pull ${settings.ollamaModel}`,
        models,
        selectedInstalled,
      };
    } catch (error) {
      return offline(settings, `Ollama is not reachable at ${settings.ollamaUrl}. ${errorMessage(error)}`);
    }
  }

  private async *streamOllama(
    settings: ModelSettings,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): AsyncIterable<string> {
    const response = await this.fetchImpl(`${trimSlash(settings.ollamaUrl)}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: settings.ollamaModel,
        messages,
        stream: true,
        options: {
          temperature: settings.temperature,
          num_ctx: settings.ollamaNumCtx,
          num_gpu: settings.ollamaNumGpu,
        },
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      const text = await response.text();
      throw new AleError('MODEL_ERROR', friendlyModelError(text, settings.ollamaModel), 502);
    }
    yield* readLines(response.body, parseOllamaLine);
  }

  private async *streamOpenAi(
    settings: ModelSettings,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): AsyncIterable<string> {
    const key = this.requireSecret('openai_api_key', 'OpenAI-compatible');
    const response = await this.fetchImpl(`${trimSlash(settings.openaiBaseUrl)}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: settings.openaiModel,
        messages,
        stream: true,
        temperature: settings.temperature,
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new AleError('MODEL_ERROR', friendlyModelError(await response.text(), settings.openaiModel), 502);
    }
    yield* readSse(response.body, parseOpenAiData);
  }

  private async *streamAnthropic(
    settings: ModelSettings,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): AsyncIterable<string> {
    const key = this.requireSecret('anthropic_api_key', 'Anthropic');
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
    const rest = messages.filter((message) => message.role !== 'system');
    const response = await this.fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: settings.anthropicModel,
        max_tokens: 2048,
        stream: true,
        system,
        messages: rest,
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new AleError('MODEL_ERROR', friendlyModelError(await response.text(), settings.anthropicModel), 502);
    }
    yield* readSse(response.body, parseAnthropicData);
  }

  private async *streamGemini(
    settings: ModelSettings,
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): AsyncIterable<string> {
    const key = this.requireSecret('gemini_api_key', 'Gemini');
    const contents = messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: message.content }],
      }));
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.geminiModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents,
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new AleError('MODEL_ERROR', friendlyModelError(await response.text(), settings.geminiModel), 502);
    }
    yield* readSse(response.body, parseGeminiData);
  }

  private requireSecret(name: string, label: string): string {
    const value = this.secret(name);
    if (!value) throw new AleError('NOT_CONFIGURED', `${label} is not configured. Add the API key in Settings.`, 409);
    return value;
  }
}

function keyFor(provider: ModelSettings['provider']): string {
  if (provider === 'anthropic') return 'anthropic_api_key';
  if (provider === 'gemini') return 'gemini_api_key';
  return 'openai_api_key';
}

function modelName(settings: ModelSettings): string {
  if (settings.provider === 'openai') return settings.openaiModel;
  if (settings.provider === 'anthropic') return settings.anthropicModel;
  if (settings.provider === 'gemini') return settings.geminiModel;
  return settings.ollamaModel;
}

function offline(settings: ModelSettings, detail: string): ModelAvailability {
  return {
    ok: false,
    provider: 'ollama',
    model: settings.ollamaModel,
    detail,
    models: [],
    selectedInstalled: false,
  };
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function friendlyModelError(text: string, model: string): string {
  const clipped = text.replace(/\s+/g, ' ').slice(0, 280);
  if (/not found|pull/i.test(clipped)) {
    return `The model ${model} is not available. If you use Ollama, run: ollama pull ${model}`;
  }
  return clipped || `The model ${model} request failed.`;
}

async function* readLines(body: ReadableStream<Uint8Array>, parse: (line: string) => string): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const token = parse(line);
      if (token) yield token;
    }
  }
  if (buffer.trim()) {
    const token = parse(buffer);
    if (token) yield token;
  }
}

async function* readSse(body: ReadableStream<Uint8Array>, parse: (data: string) => string): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n');
    buffer = chunks.pop() ?? '';
    for (const line of chunks) {
      if (!line.startsWith('data:')) continue;
      const token = parse(line.slice(5).trim());
      if (token) yield token;
    }
  }
}

export function toModelStatus(availability: ModelAvailability): ModelStatus {
  return {
    ok: availability.ok,
    provider: availability.provider,
    model: availability.model,
    detail: availability.detail,
    models: availability.models,
    selectedInstalled: availability.selectedInstalled,
  };
}
