export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const DEFAULT_RUNTIME_URL = 'http://127.0.0.1:47321';

let token = '';
let pin = '';
let resolvedBase: string | null = null;

export function setToken(value: string): void {
  token = value;
}

export function setPin(value: string): void {
  pin = value;
}

function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) return true;
  const { protocol, hostname } = window.location;
  return protocol === 'tauri:' || hostname === 'tauri.localhost' || hostname.endsWith('.tauri.localhost');
}

async function invokeTauri<T>(command: string): Promise<T> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<T> } }).__TAURI_INTERNALS__;
  if (!internals?.invoke) throw new Error('Tauri invoke is unavailable');
  return internals.invoke(command);
}

export function apiBase(): string {
  if (resolvedBase !== null) return resolvedBase;
  if (import.meta.env.VITE_API_BASE) return import.meta.env.VITE_API_BASE;
  if (isTauriRuntime()) return DEFAULT_RUNTIME_URL;
  return '';
}

export async function resolveApiBase(): Promise<string> {
  if (import.meta.env.VITE_API_BASE) {
    resolvedBase = import.meta.env.VITE_API_BASE;
    return import.meta.env.VITE_API_BASE;
  }
  if (isTauriRuntime()) {
    try {
      const url = await invokeTauri<string>('runtime_url');
      resolvedBase = url || DEFAULT_RUNTIME_URL;
      return url || DEFAULT_RUNTIME_URL;
    } catch {
      resolvedBase = DEFAULT_RUNTIME_URL;
      return DEFAULT_RUNTIME_URL;
    }
  }
  resolvedBase = '';
  return '';
}

export async function runtimeDiagnostic(): Promise<string> {
  if (!isTauriRuntime()) return '';
  try {
    const status = await invokeTauri<{ ready?: boolean; detail?: string; log_path?: string }>('runtime_status');
    const parts = [status.detail, status.log_path ? `Log: ${status.log_path}` : ''].filter(Boolean);
    return parts.join(' ');
  } catch {
    return '';
  }
}

export async function waitForRuntime(timeoutMs = 15000): Promise<void> {
  await resolveApiBase();
  const started = Date.now();
  let lastError = 'The local runtime is not responding yet.';
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${apiBase()}/api/health`);
      if (response.ok) return;
      lastError = `The local runtime returned HTTP ${response.status}.`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Failed to fetch';
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const diagnostic = await runtimeDiagnostic();
  throw new Error(diagnostic ? `${lastError} ${diagnostic}` : lastError);
}

export function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (pin) headers.set('x-ale-pin', pin);
  return headers;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (resolvedBase === null) await resolveApiBase();
  const headers = authHeaders(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(`${apiBase()}${path}`, { ...init, headers });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok) {
    if (contentType.includes('application/json')) {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      throw new ApiError(body.error?.code ?? 'ERROR', body.error?.message ?? 'Request failed', response.status);
    }
    throw new ApiError('ERROR', await response.text(), response.status);
  }
  if (contentType.includes('application/json')) return (await response.json()) as T;
  return (await response.text()) as T;
}

export async function apiBlob(path: string): Promise<Blob> {
  if (resolvedBase === null) await resolveApiBase();
  const response = await fetch(`${apiBase()}${path}`, { headers: authHeaders() });
  if (!response.ok) throw new ApiError('ERROR', 'Download failed', response.status);
  return response.blob();
}

export function eventsUrl(): string {
  return `${apiBase()}/api/events?access_token=${encodeURIComponent(token)}`;
}

export async function streamChat(
  body: unknown,
  onEvent: (event: Record<string, unknown>) => void,
): Promise<void> {
  if (resolvedBase === null) await resolveApiBase();
  const response = await fetch(`${apiBase()}/api/chat`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) {
    throw new ApiError('CHAT', 'The chat stream could not start.', response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      onEvent(JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
    }
  }
}
