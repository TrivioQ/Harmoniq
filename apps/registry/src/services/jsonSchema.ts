// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

/**
 * JSON Schema from a Zod schema, for the OpenAPI document and the published schemas.
 * Every schema is inlined (no `$defs`), and dates, which JSON can't carry, are
 * documented as the ISO 8601 strings the API accepts and returns.
 */
export function toJsonSchema(
  schema: z.ZodType,
  opts: {
    target: 'draft-07' | 'openapi-3.0';
    io: 'input' | 'output';
    /** Refuse unknown keys in every object, so editors flag misspelt keys. */
    closedObjects?: boolean;
  }
): Record<string, unknown> {
  const { closedObjects, ...params } = opts;
  return z.toJSONSchema(schema, {
    ...params,
    reused: 'inline',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      if (closedObjects && def.type === 'object' && jsonSchema.additionalProperties === undefined) {
        jsonSchema.additionalProperties = false;
      }
      if (def.type === 'date') {
        jsonSchema.type = 'string';
        jsonSchema.format = 'date-time';
      }
      // A record keyed by an enum (plan limits, features) lists its keys as properties:
      // OpenAPI 3.0 has no `propertyNames`. Partial records make them optional.
      if (def.type === 'record' && def.keyType._zod.def.type === 'enum') {
        const keyDef = def.keyType._zod.def as unknown as { entries: Record<string, string> };
        const keys = Object.values(keyDef.entries);
        const value = jsonSchema.additionalProperties ?? {};
        jsonSchema.properties = Object.fromEntries(keys.map((key) => [key, value]));
        jsonSchema.additionalProperties = false;
        delete jsonSchema.propertyNames;
        if (!def.partial) jsonSchema.required = keys;
      }
    },
  }) as Record<string, unknown>;
}
