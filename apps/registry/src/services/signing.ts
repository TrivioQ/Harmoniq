// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { createHmac, timingSafeEqual } from 'crypto';

/**
 * L-2 (security audit 2026-12): signatures on outbound deliveries (webhooks, organization
 * webhooks, HTTPS audit sinks). The original `X-Harmoniq-Signature` signs only the body, so
 * a captured delivery could be sent to the receiver again. The `-256` signature also covers
 * when it was sent; with the delivery id, a receiver refuses old and repeated deliveries.
 *
 *   X-Harmoniq-Delivery:      stable id of this delivery (the same on every retry)
 *   X-Harmoniq-Timestamp:     Unix seconds when this attempt was signed
 *   X-Harmoniq-Signature-256: t=<timestamp>,v1=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>
 *   X-Harmoniq-Signature:     hex HMAC-SHA256(secret, body); deprecated, kept for receivers
 *                             that check it
 */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const hmac = (secret: string, value: string) =>
  createHmac('sha256', secret).update(value).digest('hex');

/** The headers that sign `body` for one delivery attempt. */
export function signatureHeaders(
  secret: string,
  body: string,
  opts: { deliveryId: string; now?: number }
): Record<string, string> {
  const timestamp = Math.floor((opts.now ?? Date.now()) / 1000);
  return {
    'X-Harmoniq-Delivery': opts.deliveryId,
    'X-Harmoniq-Timestamp': String(timestamp),
    'X-Harmoniq-Signature-256': `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`,
    'X-Harmoniq-Signature': hmac(secret, body),
  };
}

/**
 * Checks an `X-Harmoniq-Signature-256` header as a receiver should: the signature matches
 * and the timestamp is within `toleranceSeconds` of now. (Receivers also remember delivery
 * ids they processed to refuse repeats within that window.) For tests, SDKs and docs.
 */
export function verifySignature(
  secret: string,
  body: string,
  header: string | null | undefined,
  opts: { now?: number; toleranceSeconds?: number } = {}
): boolean {
  const parts = Object.fromEntries(
    (header ?? '').split(',').map((part) => {
      const at = part.indexOf('=');
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
    })
  );
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return false;
  const age = Math.abs(Math.floor((opts.now ?? Date.now()) / 1000) - timestamp);
  if (age > (opts.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) return false;
  const expected = Buffer.from(hmac(secret, `${timestamp}.${body}`), 'hex');
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}
