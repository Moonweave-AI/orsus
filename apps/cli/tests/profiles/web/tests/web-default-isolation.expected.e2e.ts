/** Real Web startup, mounted plugin package identities, and delivered Client graph isolation. */

import { FiberState } from '@moonweaveai/cordis'
import type { WebBootGraph } from '@moonweaveai/orsus-client-modules/client'
import { expect, it } from 'vitest'
import { modulePackage } from './runtime-roster.ts'
import { experimentalRuntimeReferences, workspaceLayerPackages } from './runtime-roster-isolation.ts'
import { withDefaultWeb, webGet } from './default-web-process.ts'

const experimentalName = '@moonweaveai/orsus-experimental-session-inspector'

it('boots default Web with the unified organization composition, rejecting experimental modules outside the declared workspace layer', async (test) => {
  const allowedExperimental = workspaceLayerPackages()
  await withDefaultWeb(test, async ({ url, request }) => {
    const auth = await webGet(url, test.signal)
    const cookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
    expect(cookie).toBeDefined()
    const page = await webGet(new URL('/', url), test.signal, { cookie: cookie! })
    expect(page.status).toBe(200)
    const html = page.text
    const rawBoot = /globalThis\["__ORSUS_BOOT__"\] = ([\s\S]*?)<\/script>/u.exec(html)?.[1]
    expect(rawBoot, html).toBeDefined()
    const delivered = JSON.parse(rawBoot!) as WebBootGraph
    const roster = await request('roster')
    expect(roster.client).toEqual(delivered)
    expect(roster.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '@moonweaveai/orsus-host-webserver', state: FiberState.ACTIVE }),
      expect.objectContaining({ name: '@moonweaveai/orsus-client-modules', state: FiberState.ACTIVE }),
    ]))
    expect(roster.entries.some(entry => entry.name.endsWith('/runtime-roster-observer.js') && entry.state === FiberState.ACTIVE)).toBe(true)
    expect(roster.plugins.length).toBeGreaterThan(roster.entries.length)
    expect(roster.modules.some(url => modulePackage(url) === '@moonweaveai/orsus')).toBe(true)
    expect(roster.client.entries.length).toBeGreaterThan(0)
    const browser = roster.entries.find(entry => entry.name === '@moonweaveai/orsus-client-ui-sidebar-browser')
    expect(browser).toEqual(expect.objectContaining({ state: FiberState.ACTIVE }))
    expect(delivered.entries.some(entry => entry.id === '@moonweaveai/orsus-client-ui-sidebar-browser')).toBe(true)
    // The unified composition mounts the Host Schedule service once and replaces the plain schedule page
    // with the organization layer's Customize/Automations page; the clock stays preset-level.
    expect(roster.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '@moonweaveai/orsus-schedule', state: FiberState.ACTIVE }),
      expect.objectContaining({ name: '@moonweaveai/orsus-experimental-client-ui-customize', state: FiberState.ACTIVE }),
    ]))
    const plainSchedule = roster.entries.find(entry => entry.name === '@moonweaveai/orsus-client-ui-schedule')
    expect(plainSchedule).toBeDefined()
    expect(plainSchedule!.state).toBeUndefined()
    expect(delivered.entries.some(entry => entry.id === '@moonweaveai/orsus-client-ui-schedule')).toBe(false)
    expect(delivered.entries.some(entry => entry.id === '@moonweaveai/orsus-experimental-client-ui-customize')).toBe(true)
    expect(roster.entries.some(entry => entry.name === '@moonweaveai/orsus-time-context')).toBe(false)
    expect(delivered.entries.some(entry => entry.id === '@moonweaveai/orsus-time-context')).toBe(false)
    expect(experimentalRuntimeReferences(roster, allowedExperimental)).toEqual([])

    const contaminated = await request('mount-experimental')
    expect(contaminated.entries.some(entry => entry.name === experimentalName)).toBe(false)
    const mounted = contaminated.plugins.filter(plugin => plugin.modules.some(url => modulePackage(url) === experimentalName))
    expect(mounted).toEqual([expect.objectContaining({ state: FiberState.ACTIVE })])
    expect(experimentalRuntimeReferences(contaminated, allowedExperimental)).toEqual(expect.arrayContaining([
      expect.stringContaining('/packages/experimental/session-inspector/'),
    ]))
  })
})
