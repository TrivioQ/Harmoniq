// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { auditActorLabel } from '../lib/auditActor';

const generic = { system: 'Harmoniq', apiKey: 'an API key', user: 'a user' };

describe('auditActorLabel', () => {
  it('names the user or key the registry resolved', () => {
    const actor = { type: 'user' as const, id: 'u1', label: 'ana@example.com', deleted: false };
    expect(auditActorLabel({ actorType: 'user', actor }, generic)).toBe('ana@example.com');
    const key = { type: 'apiKey' as const, id: 'k1', label: 'ci-deploy', deleted: false };
    expect(auditActorLabel({ actorType: 'apiKey', actor: key }, generic)).toBe('ci-deploy');
  });

  it('falls back to the generic word, and keeps it for system actions', () => {
    expect(auditActorLabel({ actorType: 'user' }, generic)).toBe('a user');
    const actor = { type: 'system' as const, id: 'alert:1', label: 'alert:1', deleted: false };
    expect(auditActorLabel({ actorType: 'system', actor }, generic)).toBe('Harmoniq');
  });
});
