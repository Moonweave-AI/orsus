/** The organization bundle must carry one parseable layer that composes resident, memory, tools, and the profile controller. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import * as yaml from 'js-yaml'

describe('organization profile bundle', () => {
  it('declares a public layer inserting the resident stack in dependency-complete order', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      private?: boolean
      publishConfig?: { access?: string }
      orsus?: { bundle?: { patch?: string } }
      dsh?: { bundle?: { patch?: string } }
      dependencies?: Record<string, string>
    }
    expect(manifest.private).toBeUndefined()
    expect(manifest.publishConfig?.access).toBe('public')
    const patchPath = (manifest.orsus ?? manifest.dsh)?.bundle?.patch
    expect(patchPath).toBe('./cordis.patch.yml')

    const parsed = yaml.load(readFileSync(new URL(`../${patchPath!}`, import.meta.url), 'utf8'), {
      schema: entryListSchema,
    }) as { insert?: { id: string; name: string; config?: Record<string, unknown> }[] }[]
    expect(parsed).toHaveLength(1)
    const inserted = parsed[0]!.insert!
    expect(inserted.map(entry => entry.id)).toEqual([
      'resident', 'autonomy', 'human-inbox', 'memory-pipeline', 'tool-memory', 'tool-resident', 'space-peer-auth', 'resident-profile-controller',
      'command-palette', 'client-ui-knowledge',
    ])
    expect(Object.keys(manifest.dependencies!).sort()).toEqual(inserted.map(entry => entry.name).sort())
    for (const dependency of Object.values(manifest.dependencies!)) expect(dependency).toBe('workspace:*')
    expect(inserted[0]!.config).toEqual({
      maxResidents: 24, threadIdleCloseMinutes: 120, requireToolPolicy: true, requireReadIsolation: true,
    })
    expect(inserted.find(entry => entry.id === 'memory-pipeline')?.config).toMatchObject({
      storageMode: 'embedded',
    })
    expect(inserted.find(entry => entry.id === 'memory-pipeline')?.config?.legacySqlitePath).toBeUndefined()
  })
})
