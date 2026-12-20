// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

export const InstanceConfigSchema = z.object({
  key: z.string().min(1),
  value: z.record(z.string(), z.unknown()),
});

export type InstanceConfigDto = z.infer<typeof InstanceConfigSchema>;
