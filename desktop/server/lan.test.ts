import { describe, expect, it } from 'vitest';
import { isUsableLanIPv4, listLanAddresses, normalizeDesktopEndpoint, preferredLanHost } from './lan';

describe('LAN pairing helpers', () => {
  it('prefers real Wi-Fi addresses and skips loopback, link-local, and virtual adapters', () => {
    const addresses = listLanAddresses({
      'vEthernet (WSL)': [{ address: '172.22.0.1', family: 'IPv4', internal: false, netmask: '255.255.240.0', mac: '', cidr: null }],
      'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '', cidr: null }],
      Ethernet: [{ address: '169.254.10.20', family: 'IPv4', internal: false, netmask: '255.255.0.0', mac: '', cidr: null }],
      'Wi-Fi': [{ address: '192.168.1.50', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }],
      'Ethernet 2': [{ address: '10.0.0.8', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }],
    });
    expect(addresses.map((item) => item.address)).toEqual(['192.168.1.50', '10.0.0.8']);
    expect(preferredLanHost(addresses)).toBe('192.168.1.50');
    expect(isUsableLanIPv4('127.0.0.1')).toBe(false);
    expect(isUsableLanIPv4('169.254.1.1')).toBe(false);
  });

  it('normalizes pasted hosts, URLs, and pairing QR payloads', () => {
    expect(normalizeDesktopEndpoint('192.168.1.50')).toEqual({ host: '192.168.1.50', port: '47321', baseUrl: 'http://192.168.1.50:47321', code: undefined });
    expect(normalizeDesktopEndpoint('192.168.1.50:47321')).toMatchObject({ host: '192.168.1.50', port: '47321' });
    expect(normalizeDesktopEndpoint('http://192.168.1.50:47321')).toMatchObject({ host: '192.168.1.50', port: '47321' });
    expect(normalizeDesktopEndpoint('aleai://pair?host=10.0.0.8&port=47321&code=ab12cd34')).toEqual({
      host: '10.0.0.8',
      port: '47321',
      baseUrl: 'http://10.0.0.8:47321',
      code: 'AB12CD34',
    });
  });
});
