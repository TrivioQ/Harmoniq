// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import { signatureHeaders, verifySignature } from '../services/signing';

describe('Delivery signatures (L-2)', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ event: 'deploy.success', id: 1 });
  const now = Date.UTC(2026, 11, 20, 12, 0, 0);

  it('signs the timestamp with the body, and still sends the legacy signature', () => {
    const headers = signatureHeaders(secret, body, { deliveryId: 'd-1', now });
    expect(headers['X-Harmoniq-Delivery']).toBe('d-1');
    expect(headers['X-Harmoniq-Timestamp']).toBe(String(now / 1000));
    const expected = createHmac('sha256', secret)
      .update(`${now / 1000}.${body}`)
      .digest('hex');
    expect(headers['X-Harmoniq-Signature-256']).toBe(`t=${now / 1000},v1=${expected}`);
    expect(headers['X-Harmoniq-Signature']).toBe(
      createHmac('sha256', secret).update(body).digest('hex')
    );
  });

  it('verifies a fresh delivery and refuses old, tampered or forged ones', () => {
    const header = signatureHeaders(secret, body, { deliveryId: 'd', now })[
      'X-Harmoniq-Signature-256'
    ];
    expect(verifySignature(secret, body, header, { now: now + 60_000 })).toBe(true);
    // Replayed after the tolerance (5 minutes).
    expect(verifySignature(secret, body, header, { now: now + 301_000 })).toBe(false);
    expect(verifySignature(secret, `${body} `, header, { now })).toBe(false);
    expect(verifySignature('other-secret', body, header, { now })).toBe(false);
    // A new timestamp with the old signature doesn't pass.
    const moved = header.replace(`t=${now / 1000}`, `t=${now / 1000 + 100}`);
    expect(verifySignature(secret, body, moved, { now })).toBe(false);
    for (const bad of [undefined, '', 'v1=abc', `t=x,v1=${'0'.repeat(64)}`, 't=1,v1=zz']) {
      expect(verifySignature(secret, body, bad, { now })).toBe(false);
    }
  });
});
