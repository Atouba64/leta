/**
 * SSRF-safe HTTP GET for user- or console-supplied URLs.
 *
 * Defenses (each one is tested in test/safe-fetch.test.js):
 *   - https only (configurable for tests), default port only, no userinfo in URLs
 *   - hostname deny-list: localhost, *.localhost, *.local, *.internal, metadata hosts, and any
 *     single-label name (no dot)
 *   - DNS is resolved INSIDE the socket's `lookup` hook and EVERY returned address must be
 *     public. Because the check runs on the exact addresses the socket connects to, DNS
 *     rebinding between "check" and "connect" is not possible.
 *   - IP-literal hosts (which skip DNS) are checked directly
 *   - blocks private, loopback, link-local (incl. 169.254.169.254 cloud metadata), CGNAT,
 *     multicast, reserved, documentation and benchmarking ranges, Azure WireServer
 *     168.63.129.16, IPv6 ULA/link-local/site-local/multicast, and IPv4-mapped/compatible,
 *     NAT64, 6to4 and Teredo forms that could smuggle an internal IPv4 address
 *   - redirects are followed manually (max 3), and every hop is re-validated
 *   - overall deadline (default 8 s), byte cap (default 2 MB, also on decompressed output),
 *     content-type allow-list checked before the body is read
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

export class SafeFetchError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SafeFetchError';
    this.code = code;
  }
}

const blockV4 = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blockV4.addSubnet(addr, prefix, 'ipv4');
blockV4.addAddress('168.63.129.16', 'ipv4'); // Azure WireServer / host DNS

const blockV6 = new net.BlockList();
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) blockV6.addSubnet(addr, prefix, 'ipv6');

/** Expand an IPv6 string to 8 16-bit groups (handles :: and embedded dotted IPv4). */
export function expandIpv6(ip) {
  let s = ip.toLowerCase().split('%')[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const o = v4[1].split('.').map(Number);
    s = s.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.map((g) => Number.parseInt(g || '0', 16));
}

function v4FromGroups(hi, lo) {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !blockV4.check(ip, 'ipv4');
  if (family !== 6) return false;
  const g = expandIpv6(ip);
  if (g.length !== 8 || g.some((x) => !Number.isFinite(x))) return false;
  if (g.slice(0, 5).every((x) => x === 0)) {
    // ::ffff:a.b.c.d (IPv4-mapped) → judge the embedded IPv4 address.
    if (g[5] === 0xffff) return isPublicAddress(v4FromGroups(g[6], g[7]));
    // ::/96 (unspecified, loopback, deprecated IPv4-compatible) is never a valid destination.
    if (g[5] === 0) return false;
  }
  // 64:ff9b::/96 NAT64 well-known prefix embeds an IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicAddress(v4FromGroups(g[6], g[7]));
  // 2002::/16 6to4 embeds an IPv4 address in groups 1–2.
  if (g[0] === 0x2002) return isPublicAddress(v4FromGroups(g[1], g[2]));
  return !blockV6.check(ip, 'ipv6');
}

const BLOCKED_HOST = /(^|\.)(localhost|local|internal|localdomain|home\.arpa|in-addr\.arpa|ip6\.arpa)$/i;
const BLOCKED_NAMES = new Set(['metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data', 'kubernetes.default', 'kubernetes.default.svc']);

/** Validate a URL before any network activity. Throws SafeFetchError. */
export function assertSafeUrl(rawUrl, { allowedProtocols = ['https:'], allowedPorts = [''], addressPolicy = isPublicAddress } = {}) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('invalid URL', 'invalid_url');
  }
  if (!allowedProtocols.includes(u.protocol)) throw new SafeFetchError(`protocol ${u.protocol} not allowed`, 'protocol_not_allowed');
  if (u.username || u.password) throw new SafeFetchError('credentials in URL are not allowed', 'credentials_in_url');
  if (!allowedPorts.includes(u.port)) throw new SafeFetchError(`port ${u.port} not allowed`, 'port_not_allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (net.isIP(host)) {
    if (!addressPolicy(host)) throw new SafeFetchError('destination address is not allowed', 'blocked_address');
  } else {
    if (!host.includes('.') || BLOCKED_NAMES.has(host) || BLOCKED_HOST.test(host)) throw new SafeFetchError('destination host is not allowed', 'blocked_host');
  }
  return u;
}

function guardedLookup(addressPolicy, lookupImpl) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'object' && options ? options : { family: options };
    lookupImpl(hostname, { ...opts, all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: opts.family || 4 }];
      if (!list.length) return callback(new SafeFetchError('no addresses', 'dns_empty'));
      const bad = list.find((a) => !addressPolicy(a.address));
      if (bad) return callback(new SafeFetchError('destination resolves to a non-public address', 'blocked_address'));
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

function decoderFor(encoding) {
  switch (String(encoding || 'identity').toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    case 'identity':
    case '':
      return null;
    default:
      throw new SafeFetchError(`unsupported content-encoding ${encoding}`, 'unsupported_encoding');
  }
}

function charsetOf(contentType) {
  const m = /charset=([^;]+)/i.exec(contentType || '');
  const label = (m ? m[1] : 'utf-8').trim().replace(/"/g, '');
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder('utf-8');
  }
}

function requestOnce(url, { lookup, signal, headers, maxBytes, accept }) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'http:' ? http : https;
    const req = mod.request(url, { method: 'GET', headers, lookup, signal, timeout: 5000, agent: false }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ redirect: res.headers.location, status });
      }
      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      const mime = contentType.split(';')[0].trim();
      if (status < 200 || status >= 300) {
        res.resume();
        return reject(new SafeFetchError(`upstream responded ${status}`, 'upstream_status'));
      }
      if (accept.length && !accept.includes(mime)) {
        res.resume();
        return reject(new SafeFetchError(`content-type ${mime || 'unknown'} not accepted`, 'unsupported_content_type'));
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy();
        return reject(new SafeFetchError('response too large', 'too_large'));
      }
      let stream = res;
      try {
        const dec = decoderFor(res.headers['content-encoding']);
        if (dec) stream = res.pipe(dec);
      } catch (err) {
        res.destroy();
        return reject(err);
      }
      const chunks = [];
      let total = 0;
      stream.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          stream.destroy();
          reject(new SafeFetchError('response too large', 'too_large'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => resolve({ status, contentType: mime, text: charsetOf(contentType).decode(Buffer.concat(chunks)) }));
      stream.on('error', (err) => reject(err instanceof SafeFetchError ? err : new SafeFetchError(`read failed: ${err.message}`, 'read_failed')));
    });
    req.on('timeout', () => req.destroy(new SafeFetchError('socket timeout', 'timeout')));
    req.on('error', (err) => {
      if (err instanceof SafeFetchError) return reject(err);
      if (err.name === 'AbortError' || signal?.aborted) return reject(new SafeFetchError('request timed out', 'timeout'));
      // The lookup hook's SafeFetchError may arrive wrapped by the socket layer.
      if (err.cause instanceof SafeFetchError) return reject(err.cause);
      if (err.code === 'blocked_address') return reject(new SafeFetchError(err.message, 'blocked_address'));
      reject(new SafeFetchError(`request failed: ${err.code || err.message}`, 'request_failed'));
    });
    req.end();
  });
}

/**
 * @returns {Promise<{ url: string, status: number, contentType: string, text: string, redirects: number }>}
 */
export async function safeFetch(rawUrl, {
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 8000,
  maxRedirects = 3,
  accept = ['text/html', 'application/xhtml+xml'],
  allowedProtocols = ['https:'],
  allowedPorts = [''],
  addressPolicy = isPublicAddress,
  lookupImpl = dns.lookup,
  userAgent = 'LetaImporter/1.0 (+https://leta.repair)',
  signal,
} = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const lookup = guardedLookup(addressPolicy, lookupImpl);
  const headers = {
    'user-agent': userAgent,
    accept: accept.length ? `${accept.join(', ')};q=0.9, */*;q=0.1` : '*/*',
    'accept-encoding': 'gzip, deflate, br',
    'accept-language': 'en-US,en;q=0.8',
  };

  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = assertSafeUrl(current, { allowedProtocols, allowedPorts, addressPolicy });
    const res = await requestOnce(url, { lookup, signal: combined, headers, maxBytes, accept });
    if (res.redirect) {
      if (hop === maxRedirects) throw new SafeFetchError('too many redirects', 'too_many_redirects');
      current = new URL(res.redirect, url).toString();
      continue;
    }
    return { url: url.toString(), status: res.status, contentType: res.contentType, text: res.text, redirects: hop };
  }
  throw new SafeFetchError('too many redirects', 'too_many_redirects');
}
