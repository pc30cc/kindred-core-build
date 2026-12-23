// What the Mac may open for the widget bridge (agent.mjs and browser.mjs):
// port 443 of a public host name whose every address is public unicast, never
// the Mac's own network. The name is resolved here and the checked address is
// the one dialled, so a second lookup cannot answer something else.
import { lookup } from 'node:dns/promises';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, prefix, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const v6Reserved = new net.BlockList();
for (const [address, prefix] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]]) v6Reserved.addSubnet(address, prefix, 'ipv6');
export const isPublic = (address, family) => family === 4
  ? !blocked.check(address, 'ipv4')
  : publicV6.check(address, 'ipv6') && !v6Reserved.check(address, 'ipv6');
export const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** A socket to address:port, or an error after 10 s. */
export const connectTo = (options, ms = 10_000) => new Promise((resolve, reject) => {
  const socket = net.connect(options);
  const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout')); }, ms);
  socket.once('error', () => { clearTimeout(timer); socket.destroy(); reject(new Error('connect')); });
  socket.once('connect', () => { clearTimeout(timer); socket.removeAllListeners('error'); resolve(socket); });
});

/** host:443 from this Mac, after the name and every address were checked. */
export async function dial(host) {
  if (!hostPattern.test(host)) throw new Error('target');
  const answers = await lookup(host, { all: true }).catch(() => { throw new Error('dns'); });
  if (!answers.length || answers.some(a => !isPublic(a.address, a.family))) throw new Error('address');
  return connectTo({ host: answers[0].address, family: answers[0].family, port: 443 });
}
