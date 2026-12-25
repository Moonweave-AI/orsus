/** Host entrypoint registration for the agent-preset surface plugin. */

import { describe, expect, it, vi } from 'vitest'
import { apply as hostApply } from '../src/index.ts'

describe('ui-agent-preset host apply', () => {
  it('registers nothing on the host beyond its settings presentation', () => {
    const configure = vi.fn(() => () => {})
    const fiber = {}
    const child = { settings: { configure }, effect: (mount: () => () => void) => { mount() } }
    const inject = vi.fn((_services: string[], mount: (scope: typeof child) => void) => { mount(child) })
    hostApply({ inject, fiber } as never)
    expect(inject).toHaveBeenCalledExactlyOnceWith(['settings'], expect.any(Function))
    expect(configure).toHaveBeenCalledExactlyOnceWith({ auto: false }, fiber)
  })
})
