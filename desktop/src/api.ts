export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let token = '';
let pin = '';

export function setToken(value: string): void {
  token = value;
}

export function setPin(value: string): void {
  pin = value;
}

export function apiBase(): string {
  if (import.meta.env.VITE_API_BASE) return import.meta.env.VITE_API_BASE;
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return 'http://127.0.0.1:47321';
  return '';
}

export function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (pin) headers.set('x-ale-pin', pin);
  return headers;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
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
