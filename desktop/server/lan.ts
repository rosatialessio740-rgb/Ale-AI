import os from 'node:os';

export interface LanAddress {
  name: string;
  address: string;
}

const VIRTUAL_ADAPTER = /vethernet|hyper-v|wsl|docker|vbox|virtual|vmware|loopback|bluetooth|isatap|teredo|npcap|tap-windows|pseudo/i;

export const FIREWALL_HINT =
  'If the iPhone cannot reach this computer, allow ALE AI and TCP port 47321 on Private networks in Windows Defender Firewall. In an Administrator PowerShell window: New-NetFirewallRule -DisplayName "ALE AI LAN" -Direction Inbound -Protocol TCP -LocalPort 47321 -Action Allow -Profile Private';

export function listLanAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): LanAddress[] {
  const found: Array<LanAddress & { score: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries || VIRTUAL_ADAPTER.test(name)) continue;
    for (const entry of entries) {
      const family = String(entry.family);
      if (entry.internal || (family !== 'IPv4' && family !== '4')) continue;
      const address = entry.address;
      if (!isUsableLanIPv4(address)) continue;
      found.push({ name, address, score: scoreAddress(name, address) });
    }
  }
  found.sort((left, right) => right.score - left.score || left.address.localeCompare(right.address));
  const unique: LanAddress[] = [];
  for (const item of found) {
    if (!unique.some((existing) => existing.address === item.address)) {
      unique.push({ name: item.name, address: item.address });
    }
  }
  return unique;
}

export function preferredLanHost(addresses = listLanAddresses()): string {
  return addresses[0]?.address ?? '127.0.0.1';
}

export function isUsableLanIPv4(address: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return false;
  if (address.startsWith('127.') || address.startsWith('169.254.') || address === '0.0.0.0') return false;
  return true;
}

export function normalizeDesktopEndpoint(rawHost: string, rawPort = '47321'): { host: string; port: string; baseUrl: string; code?: string } {
  let text = rawHost.trim();
  if (!text) throw new Error('Enter the computer address shown in ALE AI.');
  let code: string | undefined;
  if (text.toLowerCase().startsWith('aleai://')) {
    const url = new URL(text);
    const host = url.searchParams.get('host')?.trim() ?? '';
    const port = url.searchParams.get('port')?.trim() || rawPort || '47321';
    code = url.searchParams.get('code')?.trim().toUpperCase() || undefined;
    if (!host) throw new Error('The pairing QR code is missing the computer address.');
    return { host, port, baseUrl: `http://${host}:${port}`, code };
  }
  text = text.replace(/\s+/g, '');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `http://${text}`;
  const url = new URL(text);
  const host = url.hostname;
  if (!host) throw new Error('Enter a valid computer address.');
  const port = url.port || rawPort || '47321';
  return { host, port, baseUrl: `http://${host}:${port}`, code };
}

function scoreAddress(name: string, address: string): number {
  let score = 10;
  if (address.startsWith('192.168.')) score = 100;
  else if (address.startsWith('10.')) score = 90;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score = 80;
  if (/wi-?fi|wlan|wireless/i.test(name)) score += 8;
  else if (/ethernet|eth\d*|en\d+/i.test(name)) score += 5;
  return score;
}
