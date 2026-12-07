import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import * as yaml from 'js-yaml'
import { Config } from '@moonweaveai/cantilune-experimental-watchdog/monitor'

interface Manifest {
  private?: boolean
  publishConfig?: { access?: string }
  dsh?: { bundle?: { patch?: string } }
  dependencies?: Record<string, string>
}

describe('watchdog profile layer', () => {
  it('declares a public layer whose only entry is the monitor plugin with validated defaults', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Manifest
    expect(manifest.private).toBeUndefined()
    expect(manifest.publishConfig?.access).toBe('public')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dependencies?.['@moonweaveai/cantilune-experimental-watchdog']).toBe('workspace:*')

    const parsed = yaml.load(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), {
      schema: entryListSchema,
    }) as { insert?: { id: string; name: string; config?: Record<string, unknown> }[] }[]
    const inserted = parsed.flatMap(patch => patch.insert ?? [])
    expect(inserted.map(entry => [entry.id, entry.name])).toEqual([['watchdog', '@moonweaveai/cantilune-experimental-watchdog/monitor']])
    const defaults = Config({})
    expect(inserted[0]?.config).toEqual({
      hostUrl: defaults.hostUrl,
      hostHeartbeatTimeoutSeconds: defaults.hostHeartbeatTimeoutSeconds,
      stuckTurnMinutes: defaults.stuckTurnMinutes,
      loopRepeatThreshold: defaults.loopRepeatThreshold,
      breakerWindowMinutes: defaults.breakerWindowMinutes,
      externalSendRateLimit: defaults.externalSendRateLimit,
      checkIntervalSeconds: defaults.checkIntervalSeconds,
      restartOnHeartbeatTimeout: defaults.restartOnHeartbeatTimeout,
    })
    expect(JSON.stringify(inserted[0]?.config)).not.toMatch(/token/i)
  })
})
