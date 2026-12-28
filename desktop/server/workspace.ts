import fs from 'node:fs';
import path from 'node:path';
import { AleError } from './errors';

const BLOCKED_WRITE = new Set(['.exe', '.dll', '.bat', '.cmd', '.msi', '.com', '.scr', '.ps1', '.sh', '.app', '.so', '.dylib']);

export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    for (const dir of ['tmp', 'Notes', 'Files', 'uploads', 'exports', 'scripts']) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
  }

  resolve(rel: string): string {
    if (!rel || rel.includes('\0')) throw new AleError('BAD_PATH', 'Invalid path.');
    if (path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith('\\\\')) {
      throw new AleError('BAD_PATH', 'Absolute paths are not allowed.');
    }
    const root = fs.realpathSync(this.root);
    const parts = rel.split(/[\\/]+/).filter((part) => part && part !== '.');
    let current = root;
    for (const part of parts) {
      if (part === '..') throw new AleError('BAD_PATH', 'That path leaves the ALE workspace.');
      current = path.join(current, part);
    }
    if (!inside(root, current)) throw new AleError('BAD_PATH', 'That path leaves the ALE workspace.');
    if (fs.existsSync(current)) {
      const real = fs.realpathSync(current);
      if (!inside(root, real)) throw new AleError('BAD_PATH', 'That path leaves the ALE workspace.');
      return real;
    }
    const parent = path.dirname(current);
    if (fs.existsSync(parent)) {
      const realParent = fs.realpathSync(parent);
      if (!inside(root, realParent)) throw new AleError('BAD_PATH', 'That path leaves the ALE workspace.');
    }
    return current;
  }

  readText(rel: string): string {
    const abs = this.resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new AleError('NOT_FOUND', `File not found: ${rel}`, 404);
    }
    const stat = fs.statSync(abs);
    if (stat.size > 1_000_000) throw new AleError('TOO_LARGE', 'That file is too large to read.');
    return fs.readFileSync(abs, 'utf8');
  }

  writeText(rel: string, content: string): { path: string; bytes: number; created: boolean } {
    const ext = path.extname(rel).toLowerCase();
    if (BLOCKED_WRITE.has(ext)) {
      throw new AleError('BLOCKED_TYPE', 'Scripts and programs cannot be written as ordinary files. Use an approved script action.');
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > 200_000) throw new AleError('TOO_LARGE', 'ALE AI will not write a file larger than 200 KB.');
    const abs = this.resolve(rel);
    const created = !fs.existsSync(abs);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { path: rel, bytes, created };
  }

  writeBytes(rel: string, content: Uint8Array): { path: string; bytes: number } {
    if (content.byteLength > 8_000_000) throw new AleError('TOO_LARGE', 'That file is too large to save.');
    const abs = this.resolve(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return { path: rel, bytes: content.byteLength };
  }

  deleteFile(rel: string): void {
    const abs = this.resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new AleError('NOT_FOUND', `File not found: ${rel}`, 404);
    }
    fs.unlinkSync(abs);
  }

  exists(rel: string): boolean {
    try {
      const abs = this.resolve(rel);
      return fs.existsSync(abs) && fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  }

  list(rel = '.'): Array<{ name: string; path: string; directory: boolean; bytes: number }> {
    const abs = rel === '.' ? fs.realpathSync(this.root) : this.resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      throw new AleError('NOT_FOUND', 'Folder not found.', 404);
    }
    return fs.readdirSync(abs).map((name) => {
      const child = path.join(abs, name);
      const stat = fs.statSync(child);
      const relative = path.relative(this.root, child).split(path.sep).join('/');
      return { name, path: relative, directory: stat.isDirectory(), bytes: stat.isFile() ? stat.size : 0 };
    });
  }
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
