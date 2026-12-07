import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-space'
import { describe, expect, it } from 'vitest'
import type { SpaceEventHost } from '../src/sources/space-event.ts'

describe('Space event host', () => {
  it('is satisfied by the Host context without a cast', () => {
    const ctx = new Context()
    const host: SpaceEventHost = ctx
    const stop = host.on('space/changed', () => {})
    stop()
    expect(typeof host.on).toBe('function')
  })
})
