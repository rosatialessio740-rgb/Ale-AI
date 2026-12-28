const SENSITIVE_KEYS =
  /"(password|passwd|secret|apiKey|api_key|token|access_token|refresh_token|cvv|cvc|pin|authorization|client_secret)"\s*:\s*"[^"]*"/gi;

const TOKEN_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_\-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}=*/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
];

export function luhnOk(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function redactSecrets(input: string): string {
  let text = input.replace(SENSITIVE_KEYS, '"$1":"[redacted]"');
  for (const pattern of TOKEN_PATTERNS) {
    text = text.replace(pattern, '[redacted]');
  }
  text = text.replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => (luhnOk(match) ? '[redacted-card]' : match));
  text = text.replace(/\b(password|passwd|pwd)\s*[:=]\s*\S+/gi, '$1=[redacted]');
  return text;
}

export function looksLikeSecretKey(name: string): boolean {
  return /password|secret|token|api[_-]?key|cvv|cvc|pin|authorization/i.test(name);
}
