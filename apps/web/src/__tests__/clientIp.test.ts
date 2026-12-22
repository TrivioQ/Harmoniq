// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { clientIp, normalizeAddress, trustedProxyHops, upstreamHeaders } from '../lib/clientIp';

describe('clientIp (H-2)', () => {
  it('takes the entry the nearest trusted proxy appended, not what the browser wrote', () => {
    // A browser sent "6.6.6.6"; the ingress appended the real peer.
    expect(clientIp('6.6.6.6, 203.0.113.7', 1)).toBe('203.0.113.7');
    // Two proxies (CDN, then ingress): the CDN's view of the client is second from the right.
    expect(clientIp('6.6.6.6, 198.51.100.9, 10.0.0.4', 2)).toBe('198.51.100.9');
    expect(clientIp('203.0.113.7', 1)).toBe('203.0.113.7');
  });

  it('trusts nothing without proxies, or when the chain is shorter than the proxies', () => {
    expect(clientIp('6.6.6.6', 0)).toBeUndefined();
    expect(clientIp('203.0.113.7', 2)).toBeUndefined();
    expect(clientIp(null, 1)).toBeUndefined();
    expect(clientIp('', 1)).toBeUndefined();
    expect(clientIp(' , ', 1)).toBeUndefined();
  });

  it('refuses entries that are not IP addresses', () => {
    expect(clientIp('evil.example, 203.0.113.7\r\nX-Injected: 1', 1)).toBeUndefined();
    expect(clientIp('1.2.3.4, unknown', 1)).toBeUndefined();
    expect(clientIp('1.2.3.4, 999.1.1.1', 1)).toBeUndefined();
  });

  it('normalizes ports, brackets and zones', () => {
    expect(normalizeAddress('203.0.113.7:51234')).toBe('203.0.113.7');
    expect(normalizeAddress('[2001:DB8::1]:443')).toBe('2001:db8::1');
    expect(normalizeAddress('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeAddress('::ffff:203.0.113.7')).toBe('::ffff:203.0.113.7');
    expect(normalizeAddress('::1')).toBe('::1');
    expect(normalizeAddress('1.2.3')).toBeUndefined();
    expect(normalizeAddress('abc')).toBeUndefined();
    expect(normalizeAddress(':')).toBeUndefined();
  });

  it('reads HARMONIQ_TRUSTED_PROXY_HOPS, defaulting to one proxy', () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ HARMONIQ_TRUSTED_PROXY_HOPS: '0' })).toBe(0);
    expect(trustedProxyHops({ HARMONIQ_TRUSTED_PROXY_HOPS: '2' })).toBe(2);
    expect(trustedProxyHops({ HARMONIQ_TRUSTED_PROXY_HOPS: 'many' })).toBe(1);
    expect(trustedProxyHops({ HARMONIQ_TRUSTED_PROXY_HOPS: '-1' })).toBe(1);
  });

  it('sends the registry one address and the user agent', () => {
    const headers = new Headers({
      'x-forwarded-for': '6.6.6.6, 203.0.113.7',
      'user-agent': 'Mozilla/5.0',
    });
    expect(upstreamHeaders(headers)).toEqual({
      'X-Forwarded-For': '203.0.113.7',
      'User-Agent': 'Mozilla/5.0',
    });
    expect(upstreamHeaders(new Headers())).toEqual({});
  });
});
