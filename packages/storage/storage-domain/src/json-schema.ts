/**
 * Schema of JSON values held in durable rows.
 * @module @moonweaveai/orsus-storage-domain/json-schema
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

/** Schema of one JSON value of any depth, for row fields that keep caller-defined data. */
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(jsonValueSchema), z.record(z.string(), jsonValueSchema)]),
)
