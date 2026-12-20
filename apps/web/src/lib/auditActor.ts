// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { AuditEvent } from './workspaceApi';

/**
 * Who did it, for one audit line: the name the registry resolved (a user's email, an API
 * key's name, "deleted key (…)"), else a generic word by actor type. System actions keep
 * the generic word ("Harmoniq"): their resolved label is an internal id such as `alert:…`.
 */
export function auditActorLabel(
  event: Pick<AuditEvent, 'actorType' | 'actor'>,
  generic: { system: string; apiKey: string; user: string }
): string {
  if (event.actorType === 'system') return generic.system;
  return event.actor?.label || generic[event.actorType];
}
