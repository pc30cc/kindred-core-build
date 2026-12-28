/**
 * Loaded into a spec's own server (NODE_OPTIONS=--import=…): the store's name,
 * E2E_STORE_ORIGIN, is answered by the spec's stand-in at E2E_STORE_AT, a
 * loopback address no server may be told to call. Only the network is stood in
 * for: every check of the server's own (shared/net/hostGuard.ts) runs as it is.
 */
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';

const { E2E_STORE_ORIGIN: store, E2E_STORE_AT: at } = process.env;
if (store && at) {
  const { hostname, origin } = new URL(store);
  const { lookup } = dns;
  dns.lookup = (host, options) => (host === hostname
    ? Promise.resolve(options?.all ? [{ address: '93.184.215.14', family: 4 }] : { address: '93.184.215.14', family: 4 })
    : lookup(host, options));
  syncBuiltinESMExports();
  const ask = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' || input instanceof URL ? new URL(String(input)) : null;
    return ask(url?.origin === origin ? `${at}${url.pathname}${url.search}` : input, init);
  };
}
