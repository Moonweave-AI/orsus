/** Validated profile presets and their fixed file-tool composition. */
import z from '@moonweaveai/schemastery'
import type { PresetDefinition } from './definition.ts'
import type { ManagedAgentPreset } from './types.ts'

/** Only data enters this form. The Host chooses the available plugin modules. */
export const managedPresetSchema = z.array(z.object({
  id: z.string().pattern(/^personal-[a-f\d]{32}$/).required(),
  name: z.string().pattern(/\S/).max(120).required(),
  description: z.string().max(400).default(''),
  instructions: z.string().max(16_000).default(''),
  tools: z.array(z.union(['read', 'edit', 'search'])).max(3).default([]),
  archived: z.boolean().default(false),
})).max(100).default([]).volatile()

/** Build one Settings preset from installed modules with request permission policy left in force.
 * @param preset Profile-validated fields and selected tools.
 * @returns Metadata and a declarative filesystem tool list.
 */
export function managedDefinition(preset: ManagedAgentPreset): PresetDefinition {
  const read = preset.tools.includes('read'), edit = preset.tools.includes('edit')
  const plugins: PresetDefinition['plugins'][number][] = []
  if (read || edit) plugins.push({ id: 'tool-fs', name: '@moonweaveai/cantilune-tool-fs',
    config: { read, readImage: read, write: edit, edit } })
  if (preset.tools.includes('search')) plugins.push({ id: 'tool-fs-search', name: '@moonweaveai/cantilune-tool-fs-search',
    config: { sampleOverCapGlobResults: false } })
  return { id: preset.id, name: preset.name, description: preset.description, plugins }
}
