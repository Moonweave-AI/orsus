/**
 * The team or channel a rule is bound to. The binding is catalog metadata: it names who the rule works
 * for and does not change which events match or where actions run.
 * @module @moonweaveai/cantilune-experimental-automations/binding
 */

import { z } from 'zod'
import { AutomationInvalid } from './errors.ts'
import { MAX_NAME_CHARS } from './types.ts'
import type { AutomationBinding } from './types.ts'

/** Schema of a stored {@link AutomationBinding}. */
export const bindingSchema: z.ZodType<AutomationBinding> = z.object({
  kind: z.enum(['team', 'channel']), id: z.string().min(1).max(MAX_NAME_CHARS),
}).strict()

/**
 * The stored field after a create or an update.
 * @param next - the requested binding; `null` clears it and undefined keeps the stored one.
 * @param stored - the binding the rule holds now.
 * @returns the rule field to spread, empty when the rule has no binding.
 * @throws AutomationInvalid when the requested binding breaks the schema.
 */
export function bindingField(
  next: AutomationBinding | null | undefined, stored?: AutomationBinding,
): { readonly binding?: AutomationBinding } {
  if (next === null) return {}
  if (next === undefined) return stored === undefined ? {} : { binding: stored }
  const parsed = bindingSchema.safeParse(next)
  if (!parsed.success) throw new AutomationInvalid('binding must name a team or a channel')
  return { binding: parsed.data }
}
