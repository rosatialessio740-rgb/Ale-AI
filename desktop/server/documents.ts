import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { DocumentRecord } from '../shared/types';
import type { AleDb } from './db';
import { AleError } from './errors';
import type { Workspace } from './workspace';
import { buildXlsx, escapeXml } from './xlsx';

export type ExportFormat = 'pdf' | 'markdown' | 'csv' | 'xlsx' | 'docx' | 'slides' | 'svg' | 'code';

export class DocumentService {
  constructor(
    private readonly db: AleDb,
    private readonly workspace: Workspace,
    private readonly now: () => Date,
  ) {}

  list(): DocumentRecord[] {
    return this.db.listDocuments();
  }

  async export(input: {
    format: ExportFormat;
    title: string;
    body: string;
    rows?: string[][];
  }): Promise<DocumentRecord> {
    const title = input.title.trim().slice(0, 80) || 'ALE document';
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'document';
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    let rel = '';
    let bytes: Uint8Array | null = null;
    let text: string | null = null;

    if (input.format === 'markdown') {
      rel = `exports/${slug}-${stamp}.md`;
      text = `# ${title}\n\n${input.body}\n`;
    } else if (input.format === 'csv') {
      rel = `exports/${slug}-${stamp}.csv`;
      text = rowsToCsv(input.rows ?? bodyToRows(input.body));
    } else if (input.format === 'xlsx') {
      rel = `exports/${slug}-${stamp}.xlsx`;
      bytes = buildXlsx(input.rows ?? bodyToRows(input.body));
    } else if (input.format === 'pdf') {
      rel = `exports/${slug}-${stamp}.pdf`;
      bytes = await buildPdf(title, input.body);
    } else if (input.format === 'docx') {
      rel = `exports/${slug}-${stamp}.docx`;
      bytes = await buildDocx(title, input.body);
    } else if (input.format === 'slides') {
      rel = `exports/${slug}-${stamp}.html`;
      text = buildSlides(title, input.body);
    } else if (input.format === 'svg') {
      rel = `exports/${slug}-${stamp}.svg`;
      text = buildSvg(title, input.body);
    } else if (input.format === 'code') {
      rel = `exports/${slug}-${stamp}.ts`;
      text = input.body;
    } else {
      throw new AleError('BAD_FORMAT', 'Unsupported export format.');
    }

    if (text != null) this.workspace.writeText(rel, text);
    else if (bytes) this.workspace.writeBytes(rel, bytes);
    return this.db.addDocument(title, input.format, rel, this.now().toISOString());
  }
}

function bodyToRows(body: string): string[][] {
  const lines = body.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [['Note'], ['']];
  return lines.map((line) => line.split(',').map((cell) => cell.trim()));
}

function rowsToCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          if (/[",\n]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
          return cell;
        })
        .join(','),
    )
    .join('\n');
}

async function buildPdf(title: string, body: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([612, 792]);
  let y = 740;
  page.drawText(title.slice(0, 80), { x: 48, y, size: 18, font: bold, color: rgb(0.12, 0.16, 0.22) });
  y -= 32;
  const paragraphs = body.split(/\n/);
  for (const paragraph of paragraphs) {
    const lines = wrap(paragraph || ' ', 500, font, 11);
    for (const line of lines) {
      if (y < 56) {
        page = pdf.addPage([612, 792]);
        y = 740;
      }
      page.drawText(line, { x: 48, y, size: 11, font, color: rgb(0.15, 0.17, 0.2) });
      y -= 16;
    }
  }
  return pdf.save();
}

function wrap(text: string, width: number, font: { widthOfTextAtSize: (text: string, size: number) => number }, size: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

async function buildDocx(title: string, body: string): Promise<Uint8Array> {
  const children = [
    new Paragraph({ text: title, heading: HeadingLevel.HEADING_1 }),
    ...body.split(/\n/).map((line) => new Paragraph({ children: [new TextRun(line)] })),
  ];
  const doc = new Document({ sections: [{ children }] });
  const buffer = await Packer.toBuffer(doc);
  return new Uint8Array(buffer);
}

function buildSlides(title: string, body: string): string {
  const slides = body
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  const sections = (slides.length ? slides : [body || title])
    .map(
      (chunk, index) =>
        `<section><p class="kicker">Slide ${index + 1}</p><h2>${escapeXml(chunk.split('\n')[0] ?? title)}</h2><p>${escapeXml(chunk)}</p></section>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeXml(title)}</title>
<style>
  body { margin: 0; font-family: Georgia, serif; background: #f7f5f2; color: #1d2128; }
  section { min-height: 100vh; padding: 8vh 10vw; box-sizing: border-box; }
  .kicker { color: #2f7cf6; letter-spacing: .08em; text-transform: uppercase; font-size: 12px; }
  h2 { font-size: 42px; margin: 0 0 16px; }
  p { font-size: 20px; line-height: 1.5; max-width: 40rem; }
</style></head><body>
<section><p class="kicker">ALE AI</p><h1>${escapeXml(title)}</h1></section>
${sections}
</body></html>`;
}

export function buildSvg(title: string, prompt: string): string {
  const safeTitle = escapeXml(title.slice(0, 60));
  const safePrompt = escapeXml(prompt.slice(0, 180));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f7f5f2"/>
      <stop offset="100%" stop-color="#e7f0fb"/>
    </linearGradient>
  </defs>
  <rect width="960" height="640" fill="url(#bg)"/>
  <circle cx="480" cy="250" r="120" fill="#f4e6d4"/>
  <circle cx="480" cy="230" r="70" fill="#fff8f1"/>
  <circle cx="456" cy="224" r="8" fill="#1a1a1a"/>
  <circle cx="504" cy="224" r="8" fill="#1a1a1a"/>
  <ellipse cx="438" cy="246" rx="12" ry="7" fill="#f3b7b0"/>
  <ellipse cx="522" cy="246" rx="12" ry="7" fill="#f3b7b0"/>
  <path d="M462 258 Q480 270 498 258" fill="none" stroke="#1a1a1a" stroke-width="3" stroke-linecap="round"/>
  <text x="480" y="430" text-anchor="middle" font-family="Georgia, serif" font-size="28" fill="#1d2128">${safeTitle}</text>
  <text x="480" y="470" text-anchor="middle" font-family="Georgia, serif" font-size="16" fill="#5c6773">${safePrompt}</text>
  <text x="480" y="560" text-anchor="middle" font-family="Georgia, serif" font-size="13" fill="#2f7cf6">Local illustration by ALE AI</text>
</svg>`;
}
