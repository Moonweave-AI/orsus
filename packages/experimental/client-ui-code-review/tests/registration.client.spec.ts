// @vitest-environment jsdom
/** Browser registration: the Remote mount, the page, its sidebar row and count, and their removal. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import * as hostEntry from '../src/index.ts'
import * as clientEntry from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import { fakeApi } from './fixtures.client.ts'

// The generated contribution exists only after the Host package is built.
vi.mock('@moonweaveai/orsus-experimental-code-review/remote', () => ({ default: {} }))

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

describe('Code review browser plugin', () => {
  it('registers the page under the sidebar id the More view orders first, reads the count, and unregisters', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const api = fakeApi()
    const unmount = vi.fn(async () => undefined)
    const access = { signal: new AbortController().signal, revision: 0 }
    Object.assign(runtime.remote, { $mount: vi.fn(async () => unmount), codeReview: api })
    runtime.ctx.provide('remote.codeReview' as never, api as never)
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
    runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    runtime.ctx.provide('layout', { selectPanel: vi.fn() } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.panel.badge': { kind: 'list', scope: 'root' },
    })
    const handle = await runtime.mount(clientEntry)

    await vi.waitFor(() => { expect(api.list).toHaveBeenCalledWith({ state: 'open' }, expect.anything()) })
    expect(runtime.slots.entries('main').map(entry => entry.options['key'])).toEqual(['code-review'])
    const row = runtime.slots.entries('sidebar.panellist')[0]!.options
    expect(row['id']).toBe('code-review')
    expect('label' in row && typeof row.label === 'function' ? row.label() : undefined).toBe(en.title)
    const badge = runtime.renderSlot('sidebar.panel.badge', {} as never, {})
    await badge.view.findByLabelText('1 reviews need you')

    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    hostEntry.apply()
  })
})
