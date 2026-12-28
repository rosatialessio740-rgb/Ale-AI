import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAppName } from './apps';
import { AleError } from './errors';
import type { Workspace } from './workspace';

const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,60}$/;

const CATASTROPHIC = [
  /\brm\s+-rf\s+\/(?:\s|$)/,
  /\bformat\s+[a-z]:/i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  /curl[^\n]*\|\s*(?:ba)?sh/i,
  /Invoke-WebRequest[\s\S]{0,80}\|\s*Invoke-Expression/i,
  /\bmkfs\b/,
  /\bdd\s+if=.*of=\/dev\//,
];

export interface OsResult {
  ok: boolean;
  code: string;
  message: string;
  stdout?: string;
  stderr?: string;
}

export class OsGateway {
  private children = new Set<ChildProcess>();

  constructor(private readonly workspace: Workspace) {}

  trackStop(onStop: (kill: () => void) => void): void {
    onStop(() => this.killAll());
  }

  killAll(): void {
    for (const child of this.children) {
      try {
        child.kill('SIGTERM');
      } catch {
        // The process may already have exited.
      }
    }
  }

  validateAppName(name: string): void {
    if (!APP_NAME.test(name)) {
      throw new AleError('BAD_APP', 'Application names may only contain letters, numbers, spaces, dots, underscores, and hyphens.');
    }
  }

  async openApp(name: string): Promise<OsResult> {
    const resolved = resolveAppName(name);
    this.validateAppName(resolved);
    if (process.platform !== 'win32') {
      return {
        ok: false,
        code: 'PLATFORM_UNSUPPORTED',
        message: 'Opening desktop applications is available in the Windows app. Nothing was launched.',
      };
    }
    await spawnDetached('cmd.exe', ['/C', 'start', '', resolved]);
    return { ok: true, code: 'STARTED', message: `Started ${resolved}.` };
  }

  async openUrl(url: string): Promise<OsResult> {
    if (!/^https?:\/\//i.test(url)) {
      throw new AleError('BAD_URL', 'Only http and https URLs can be opened.');
    }
    if (process.platform !== 'win32') {
      return {
        ok: false,
        code: 'PLATFORM_UNSUPPORTED',
        message: 'Opening the system browser is available in the Windows app. The page was not launched on screen.',
      };
    }
    await spawnDetached('cmd.exe', ['/C', 'start', '', url]);
    return { ok: true, code: 'STARTED', message: `Opened ${url} in the default browser.` };
  }

  async listWindows(): Promise<OsResult> {
    if (process.platform !== 'win32') {
      return {
        ok: false,
        code: 'PLATFORM_UNSUPPORTED',
        message: 'Listing windows is available in the Windows app.',
      };
    }
    const output = await runCaptured(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -ExpandProperty MainWindowTitle',
      ],
      this.workspace.root,
      this.children,
      8000,
    );
    return { ok: true, code: 'OK', message: 'Window titles listed.', stdout: output.stdout, stderr: output.stderr };
  }

  async runScript(script: string, shell: 'bash' | 'powershell', id: string): Promise<OsResult> {
    if (script.length > 32_000) throw new AleError('TOO_LARGE', 'Scripts must be 32 KB or smaller.');
    if (CATASTROPHIC.some((pattern) => pattern.test(script))) {
      throw new AleError('SCRIPT_BLOCKED', 'That script matches a blocked destructive pattern and was not run.');
    }
    const ext = shell === 'powershell' || process.platform === 'win32' ? 'ps1' : 'sh';
    const rel = `scripts/${id}.${ext}`;
    const abs = this.workspace.resolve(rel);
    fs.writeFileSync(abs, script, 'utf8');
    const command = ext === 'ps1' ? 'powershell.exe' : 'bash';
    const args = ext === 'ps1' ? ['-NoProfile', '-File', abs] : [abs];
    if (ext === 'ps1' && process.platform !== 'win32') {
      return {
        ok: false,
        code: 'PLATFORM_UNSUPPORTED',
        message: 'PowerShell scripts run on Windows. Nothing was executed.',
      };
    }
    const output = await runCaptured(command, args, this.workspace.root, this.children, 20_000);
    return {
      ok: output.code === 0,
      code: output.code === 0 ? 'OK' : 'SCRIPT_FAILED',
      message: output.code === 0 ? 'Script finished.' : `Script exited with code ${output.code}.`,
      stdout: output.stdout,
      stderr: output.stderr,
    };
  }
}

function spawnDetached(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
    child.on('error', reject);
    child.unref();
    resolve();
  });
}

function runCaptured(
  command: string,
  args: string[],
  cwd: string,
  children: Set<ChildProcess>,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      env: {
        PATH: process.env.PATH ?? '',
        LANG: process.env.LANG ?? 'C.UTF-8',
        HOME: cwd,
        TMPDIR: path.join(cwd, 'tmp'),
      },
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(0, 100_000);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(0, 100_000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      children.delete(child);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      children.delete(child);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
