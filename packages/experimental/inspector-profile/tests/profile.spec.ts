/** The optional Developer Tools bundle enables both inspectors, including fetch capture. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import * as yaml from 'js-yaml'

describe('Inspector profile bundle', () => {
  it('publishes one layer containing both inspectors', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      publishConfig: { access: string }
      orsus?: { bundle: { patch: string } }
      dsh?: { bundle: { patch: string } }
      dependencies: Record<string, string>
    }
    const bundle = (manifest.orsus ?? manifest.dsh)!.bundle
    expect(manifest.publishConfig.access).toBe('public')
    expect(bundle.patch).toBe('./cordis.patch.yml')
    expect(manifest.dependencies).toEqual({
      '@moonweaveai/orsus-experimental-inspector': 'workspace:*',
      '@moonweaveai/orsus-experimental-session-inspector': 'workspace:*',
    })
    expect(yaml.load(readFileSync(new URL(`../${bundle.patch}`, import.meta.url), 'utf8'), {
      schema: entryListSchema,
    })).toEqual([{ insert: [
      {
        id: 'experimental-inspector', name: '@moonweaveai/orsus-experimental-inspector',
        disabled: false, config: { captureFetch: true },
      },
      { id: 'session-inspector', name: '@moonweaveai/orsus-experimental-session-inspector' },
    ] }])
  })
})
