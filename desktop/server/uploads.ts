import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { AttachmentMeta } from '../shared/types';
import { AleError } from './errors';
import { randomId } from './secrets';
import type { Workspace } from './workspace';

export interface IncomingAttachment {
  name: string;
  mime: string;
  dataBase64: string;
}

export interface SavedAttachment {
  meta: AttachmentMeta;
  extractedText: string;
}

const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.json', '.html', '.ics', '.svg']);

export async function saveAttachment(workspace: Workspace, input: IncomingAttachment): Promise<SavedAttachment> {
  const safeName = input.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'upload';
  const bytes = Buffer.from(input.dataBase64, 'base64');
  if (bytes.byteLength === 0) throw new AleError('EMPTY_FILE', 'The uploaded file is empty.');
  if (bytes.byteLength > 8_000_000) throw new AleError('TOO_LARGE', 'Uploads must be 8 MB or smaller.');
  const id = randomId();
  const rel = `uploads/${id}-${safeName}`;
  workspace.writeBytes(rel, bytes);
  const extractedText = await extractText(safeName, input.mime, bytes);
  return {
    meta: {
      id,
      name: safeName,
      mime: input.mime || 'application/octet-stream',
      path: rel,
      extracted: extractedText.length > 0,
    },
    extractedText,
  };
}

export async function extractText(name: string, mime: string, bytes: Buffer): Promise<string> {
  const ext = path.extname(name).toLowerCase();
  if (mime.startsWith('text/') || TEXT_EXT.has(ext)) {
    return bytes.toString('utf8').slice(0, 40_000);
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    return (await extractPdf(bytes)).slice(0, 40_000);
  }
  if (ext === '.docx' || mime.includes('wordprocessingml')) {
    return extractDocx(bytes).slice(0, 40_000);
  }
  if (mime.startsWith('image/')) return '';
  return '';
}

async function extractPdf(bytes: Buffer): Promise<string> {
  try {
    const unpdf = await import('unpdf');
    const pdf = await unpdf.getDocumentProxy(new Uint8Array(bytes));
    const result = await unpdf.extractText(pdf, { mergePages: true });
    if (result.text.trim()) return result.text;
  } catch {
    // Fall through to the literal-string extractor for simple PDFs.
  }
  return extractPdfLiterals(bytes);
}

export function extractPdfLiterals(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  const parts: string[] = [];
  const pattern = /\((?:\\.|[^\\)])*\)\s*Tj/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw))) {
    const inner = match[0].slice(1, match[0].lastIndexOf(')'));
    parts.push(inner.replace(/\\([\\()])/g, '$1'));
  }
  return parts.join(' ').trim();
}

function extractDocx(bytes: Buffer): string {
  try {
    const files = unzipSync(new Uint8Array(bytes));
    const xml = files['word/document.xml'];
    if (!xml) return '';
    return strFromU8(xml)
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
  } catch {
    return '';
  }
}

export function extractiveSummary(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'There was no readable text to summarize.';
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter(Boolean);
  const picked = sentences.slice(0, 6).join(' ');
  return picked.slice(0, 1200);
}
