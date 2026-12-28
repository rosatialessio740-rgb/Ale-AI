const APP_ALIASES: Record<string, string> = {
  'blocco note': 'notepad',
  notepad: 'notepad',
  'blocco-note': 'notepad',
  calcolatrice: 'calc',
  calculator: 'calc',
  calc: 'calc',
  'esplora file': 'explorer',
  'file explorer': 'explorer',
  explorer: 'explorer',
  chrome: 'chrome',
  'google chrome': 'chrome',
  edge: 'msedge',
  'microsoft edge': 'msedge',
  msedge: 'msedge',
  spotify: 'spotify',
  vscode: 'code',
  'visual studio code': 'code',
  code: 'code',
  paint: 'mspaint',
  'wordpad': 'wordpad',
  cmd: 'cmd',
  'prompt dei comandi': 'cmd',
  powershell: 'powershell',
  'task manager': 'taskmgr',
  'gestione attivita': 'taskmgr',
  'gestione attività': 'taskmgr',
};

export function resolveAppName(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return APP_ALIASES[key] ?? raw.trim();
}

export function looksLikeAppName(raw: string): boolean {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return Boolean(APP_ALIASES[key]);
}
