// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * L-4 (security audit 2026-12): credentials that must never reach a log line, whichever
 * logger writes it (Fastify's request logger, the container's PinoLogger). Fastify logs
 * no headers or bodies by default; this keeps it so when someone logs a request, a body
 * or an options object. Error codes (`err.code`) stay readable on purpose.
 */
const SECRET_KEYS = [
  'password',
  'secret',
  'clientSecret',
  'accessToken',
  'refreshToken',
  'ssoRefreshToken',
  'token',
  'setupToken',
  'challenge',
  'credentials',
  'spPrivateKey',
  'privateKey',
  'secretAccessKey',
];

export const LOG_REDACT_PATHS: string[] = [
  ...['req.headers', 'headers', 'request.headers'].flatMap((h) => [
    `${h}.authorization`,
    `${h}.cookie`,
    `${h}["set-cookie"]`,
    `${h}["x-harmoniq-internal"]`,
  ]),
  ...SECRET_KEYS,
  ...SECRET_KEYS.map((key) => `*.${key}`),
  ...SECRET_KEYS.map((key) => `body.${key}`),
];

/** Pino's `redact` option: the paths, replaced (not removed) so a reader sees they were set. */
export const LOG_REDACT = { paths: LOG_REDACT_PATHS, censor: '[redacted]' };
