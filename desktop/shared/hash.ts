import { createHash } from 'node:crypto';

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort()) {
      out[key] = sortValue(input[key]);
    }
    return out;
  }
  return value;
}

/**
 * Execution-relevant hash. Rust recomputes the same string:
 * actionType \n target \n sortedFiles joined by | \n canonical payload JSON
 */
export function actionHash(
  actionType: string,
  target: string,
  files: string[],
  payloadCanonical: string,
): string {
  const filesSorted = [...files].sort();
  const canonical = [actionType, target, filesSorted.join('|'), payloadCanonical].join('\n');
  return sha256Hex(canonical);
}
