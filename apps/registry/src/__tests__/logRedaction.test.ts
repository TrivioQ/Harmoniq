// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { Writable } from 'stream';
import pino from 'pino';
import { LOG_REDACT } from '../logRedaction';

describe('Log redaction (L-4)', () => {
  const capture = () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    return { logger: pino({ redact: LOG_REDACT }, stream), lines };
  };

  it('replaces credentials in headers, bodies and nested options', () => {
    const { logger, lines } = capture();
    logger.info(
      {
        req: {
          method: 'POST',
          url: '/api/auth/refresh',
          headers: {
            authorization: 'Bearer hq_abc_secret',
            cookie: 'hq_session=jwt',
            'x-harmoniq-internal': 'internal-secret',
            'user-agent': 'curl/8',
          },
        },
        body: { refreshToken: 'rt-123', email: 'a@example.com' },
        storage: { bucket: 'b', secretAccessKey: 'AKIA-SECRET' },
        clientSecret: 'oidc-secret',
        err: { code: 'P2002', message: 'Unique constraint' },
      },
      'request'
    );
    const line = lines.join('');
    for (const secret of [
      'hq_abc_secret',
      'hq_session=jwt',
      'internal-secret',
      'rt-123',
      'AKIA-SECRET',
      'oidc-secret',
    ]) {
      expect(line, secret).not.toContain(secret);
    }
    const logged = JSON.parse(line);
    expect(logged.req.headers.authorization).toBe('[redacted]');
    // What helps debugging stays.
    expect(logged.req.headers['user-agent']).toBe('curl/8');
    expect(logged.body.email).toBe('a@example.com');
    expect(logged.err.code).toBe('P2002');
  });
});
