const MAX_LINES = 400;

export function unifiedDiff(filePath: string, before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  const header = `--- a/${filePath}\n+++ b/${filePath}`;
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return `${header}\n@@ file is large; showing a length summary @@\n-${a.length} lines\n+${b.length} lines`;
  }
  const lcs = longestCommonSubsequence(a, b);
  const lines: string[] = [header, '@@'];
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < a.length || j < b.length) {
    if (k < lcs.length && i < a.length && j < b.length && a[i] === lcs[k] && b[j] === lcs[k]) {
      lines.push(` ${a[i]}`);
      i += 1;
      j += 1;
      k += 1;
    } else if (j < b.length && (k >= lcs.length || b[j] !== lcs[k])) {
      lines.push(`+${b[j]}`);
      j += 1;
    } else if (i < a.length) {
      lines.push(`-${a[i]}`);
      i += 1;
    } else {
      break;
    }
  }
  return lines.join('\n');
}

function longestCommonSubsequence(a: string[], b: string[]): string[] {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(a[i]);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return out;
}
