import os from 'node:os';

const VIRTUAL = /vethernet|virtual|vmware|vbox|wsl|docker|tailscale|zerotier|vpn|hyper-v|^br-|^veth/i;
const WIFI = /wi-?fi|wlan|無線|无线/i;

/** 列出其他裝置可能連得到的 IPv4 位址，最可能的排在最前面。 */
export function listAddresses(interfaces = os.networkInterfaces()) {
  const score = (name) => (VIRTUAL.test(name) ? 2 : WIFI.test(name) ? 0 : 1);
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list ?? []).map((info) => ({ name, ...info })))
    .filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
    .sort((a, b) => score(a.name) - score(b.name))
    .map(({ name, address }) => ({ name, address }));
}
