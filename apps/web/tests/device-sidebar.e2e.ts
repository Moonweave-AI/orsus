/** Assembled organization device launchers retain resident tools without replacing the main conversation. */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { EngineClient, volumeNameOf } from '@moonweaveai/orsus-experimental-environment-docker'
import { MAIN_TOPIC_KEY, ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-resident-profile-controller'
import { launchWebScaffold, seedSession, selectedSessionFixture, watchConsole } from './scaffold.ts'
import { newEnglishPage, sidebarRows } from './support.ts'

it.skipIf(process.env.ORSUS_DEVICE_SIDEBAR_CONTAINER !== '1')('opens resident workstation tabs, keeps the main page, and recovers the sidebar after resizing', async () => {
  const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
  })
  const fixtureResidents = new Set<string>()
  try {
    const { space, principalId } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Device tester', 'Device sidebar evidence')
    const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
    await host.ctx.spaceRegistry.setMount(space.id, workspace.id)
    const fixturePath = await selectedSessionFixture(fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url)))
    const fixture = (await readFile(fixturePath, 'utf8')).replaceAll('Reply with the single word', 'DeviceSidebarMain')
    const mainSession = await seedSession(host, fixture, '11111111-2222-4333-8444-666666666666')
    await workspace.attachSession(mainSession)
    await host.ctx.sessionController.rename({ sessionId: mainSession, title: 'DeviceSidebarMain' })
    const catalog = await host.ctx.sessionController.list({}, new AbortController().signal)
    expect(catalog.items.some(item => item.sessionId === mainSession)).toBe(true)
    const created = await host.ctx.agentManagement.create({ principalId, spaceId: space.id }, {
      requestId: 'device-sidebar-agent', name: 'Device reviewer', model: 'orsus-official/orsus-v4-flash',
      systemPrompt: 'Review the device sidebar.', pluginPermissions: {},
    })
    const residentId = ResidentId(created.residentId)
    fixtureResidents.add(residentId)
    const secondary = await host.ctx.agentManagement.create({ principalId, spaceId: space.id }, {
      requestId: 'device-sidebar-secondary', name: 'Other device reviewer', model: 'orsus-official/orsus-v4-flash',
      systemPrompt: 'Review another device.', pluginPermissions: {},
    })
    const secondaryId = ResidentId(secondary.residentId)
    fixtureResidents.add(secondaryId)
    await host.ctx.residents.openThread(secondaryId, MAIN_TOPIC_KEY)
    const secondaryEnvironment = host.ctx.environments.list().find(item => item.owner.kind === 'resident' && item.owner.id === secondaryId)
    if (secondaryEnvironment?.provider !== 'docker') throw new Error('The secondary fixture resident did not receive its own container')
    const browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    try {
      let delayProjection = false
      const projectionFrames: Array<() => void> = []
      await page.routeWebSocket(url => url.port === new URL(host.authenticatedUrl).port, (socket) => {
        const server = socket.connectToServer()
        server.onMessage((message) => {
          if (delayProjection) projectionFrames.push(() => { socket.send(message) })
          else socket.send(message)
        })
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      page.setDefaultTimeout(15_000)
      const console = watchConsole(page)
      await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('button', { name: 'Find sessions', exact: true }).click()
      await page.getByPlaceholder('Session, workspace or agent', { exact: false }).fill('DeviceSidebarMain')
      await sidebarRows(page).filter({ hasText: 'DeviceSidebarMain' }).first().click()
      const mainHeader = page.locator('[data-conversation-header-leading]').locator('..')
      const composerFooter = page.locator('[data-composer-footer]').filter({
        has: page.locator('[data-environment-target-pill]'),
      })
      const device = composerFooter.locator('[data-environment-target-pill]')
      await page.setViewportSize({ width: 800, height: 700 })
      await device.waitFor()
      expect(await mainHeader.locator('[data-environment-target-pill]').count()).toBe(0)
      await composerFooter.getByRole('button', { name: /^Access mode, current:/ }).waitFor()
      await composerFooter.getByRole('button', { name: 'Branches' }).waitFor()
      await composerFooter.locator('[data-session-workspace]').waitFor()
      await device.focus()
      await device.press('ArrowDown')
      const menu = page.getByRole('menu', { name: 'Work device', exact: true })
      await menu.waitFor()
      expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['Local', 'Agent computer', 'SSH'])
      const menuBounds = await menu.boundingBox()
      expect(menuBounds?.x).toBeGreaterThanOrEqual(0)
      expect((menuBounds?.x ?? 0) + (menuBounds?.width ?? 0)).toBeLessThanOrEqual(800)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      expect(await device.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true)
      await page.setViewportSize({ width: 1440, height: 900 })
      // The computer opens from the agent's profile; that page stays the main page and no conversation replaces it.
      const mainStays = async () => { expect(await composerFooter.count()).toBe(0) }
      const names = { browser: 'Browser', terminal: 'Terminal', files: 'Files' }
      const launch = async (surface: 'browser' | 'terminal' | 'files', delay = false, targetResident = residentId) => {
        await page.getByRole('button', { name: 'Org & agents', exact: true }).first().click()
        const agentName = targetResident === residentId ? 'Device reviewer' : 'Other device reviewer'
        await page.getByRole('button', { name: new RegExp(`^${agentName}\\b`) }).first().click()
        await page.locator(`[data-computer-button="${targetResident}"]`).click()
        delayProjection = delay
        await page.getByRole('menuitem', { name: names[surface], exact: true }).click()
      }
      await launch('browser', true)
      await expect.poll(() => host.ctx.residents.threads(residentId).length, { timeout: 30_000 }).toBeGreaterThan(0)
      const residentSessionId = host.ctx.residents.threads(residentId)[0]?.sessionId
      if (residentSessionId === undefined) throw new Error('Device launch did not create a resident Session')
      const panel = page.locator(`[data-sidebar-right-panel][data-sidebar-right-session="${residentSessionId}"]`)
      expect(projectionFrames.length).toBeGreaterThan(0)
      expect(await panel.count()).toBe(0)
      delayProjection = false
      for (const release of projectionFrames.splice(0)) release()
      await panel.locator('[data-environment-view]').waitFor()
      await expect.poll(() => panel.getAttribute('data-sidebar-right-open')).toBe('true')
      await mainStays()
      expect(await page.locator('[data-sidebar-right-toggle]').isEnabled()).toBe(true)
      await expect.poll(() => panel.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), { timeout: 60_000 }).toBe(true)
      const environment = host.ctx.environments.list().find(item => item.owner.kind === 'resident' && item.owner.id === residentId)
      expect(environment?.provider).toBe('docker')
      expect(environment?.id).not.toBe(secondaryEnvironment.id)
      // Reload retains the real Resident Session and exercises its existing-thread opener.
      await page.reload({ waitUntil: 'load' })
      await device.waitFor()
      await launch('browser')
      await expect.poll(() => panel.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), { timeout: 60_000 }).toBe(true)
      expect(host.ctx.residents.threads(residentId).map(thread => thread.sessionId)).toEqual([residentSessionId])
      await launch('browser', false, secondaryId)
      const secondarySession = host.ctx.residents.threads(secondaryId)[0]?.sessionId
      const secondaryPanel = page.locator(`[data-sidebar-right-panel][data-sidebar-right-session="${secondarySession}"]`)
      await expect.poll(() => secondaryPanel.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), { timeout: 60_000 }).toBe(true)
      expect(await panel.isVisible()).toBe(false)
      await launch('browser')
      await expect.poll(() => panel.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), { timeout: 60_000 }).toBe(true)
      expect(await secondaryPanel.isVisible()).toBe(false)
      expect(host.ctx.environments.list().find(item => item.owner.kind === 'resident' && item.owner.id === residentId)?.id).toBe(environment?.id)
      expect(secondarySession).not.toBe(residentSessionId)
      await mainStays()
      await panel.locator('[data-environment-menu-trigger]').click()
      await panel.locator('[data-environment-advanced-trigger]').click()
      const staleTarget = panel.locator(`[data-target-id="${secondaryEnvironment.id}"]`)
      await staleTarget.waitFor()
      await host.ctx.environments.destroyEnv(secondaryEnvironment.id)
      await staleTarget.click()
      await panel.getByText('Could not switch execution target. Try again.', { exact: true }).waitFor()
      await expect.poll(() => staleTarget.isEnabled()).toBe(true)
      expect(await panel.getByRole('button', { name: 'Start', exact: true }).isEnabled()).toBe(true)
      await panel.getByRole('button', { name: 'Start', exact: true }).click()
      await expect.poll(() => panel.locator('img').evaluateAll(images => images.some(image => image instanceof HTMLImageElement && image.naturalWidth > 0)), { timeout: 60_000 }).toBe(true)
      await expect.poll(() => panel.getByText('Could not switch execution target. Try again.', { exact: true }).count()).toBe(0)
      expect(host.ctx.environments.list().find(item => item.id === environment?.id)?.owner.id).toBe(residentId)
      await panel.locator('[data-environment-menu-trigger]').click()
      await launch('terminal')
      await panel.locator('.xterm-helper-textarea').waitFor()
      await panel.locator('.xterm-helper-textarea').click()
      await page.keyboard.insertText('echo DEVICE_SIDEBAR_TERMINAL_READY')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await panel.locator('.xterm-rows').innerText()).split('\n').some(line => line.trim() === 'DEVICE_SIDEBAR_TERMINAL_READY')).toBe(true)
      await page.keyboard.insertText('echo DEVICE_SIDEBAR_FILE_CONTENT | tee device-sidebar-proof.txt')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await panel.locator('.xterm-rows').innerText()).split('\n').some(line => line.trim() === 'DEVICE_SIDEBAR_FILE_CONTENT')).toBe(true)
      await mainStays()
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => panel.getAttribute('data-sidebar-right-open')).toBeNull()
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => panel.getAttribute('data-sidebar-right-open')).toBe('true')
      await page.setViewportSize({ width: 900, height: 700 })
      await expect.poll(() => panel.getAttribute('data-sidebar-right-open')).toBe('true')
      const box = await panel.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.width).toBeGreaterThan(200)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => panel.getAttribute('data-sidebar-right-panel')).toBe('bottom')
      expect(await page.locator('[data-sidebar-right-toggle]').isEnabled()).toBe(true)
      const shots = process.env.ORSUS_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: join(shots, 'resident-device-sidebar-mobile.png'), animations: 'disabled' })
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await launch('files')
      const files = panel.locator('[data-workbench-files]')
      await files.getByRole('button', { name: 'device-sidebar-proof.txt', exact: true }).click()
      await expect.poll(() => files.locator('[data-workbench-file-editor]').inputValue()).toBe('DEVICE_SIDEBAR_FILE_CONTENT\n')
      await mainStays()
      const other = await host.ctx.spaceController.createSpace({ title: 'Other device Space' })
      await page.getByRole('button', { name: /^Switch space · / }).click()
      await page.getByRole('menuitemradio', { name: other.space.title, exact: true }).click()
      await expect.poll(() => panel.isVisible()).toBe(false)
      expect(console.pageErrors).toEqual([])
    } catch (error) {
      const shots = process.env.ORSUS_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: join(shots, 'resident-device-sidebar-failed.png'), animations: 'disabled' })
      }
      throw error
    } finally {
      await browser.close()
    }
  } finally {
    try {
      const volumes = new Set<string>()
      for (const environment of host.ctx.environments.list()) {
        if (environment.provider === 'host' || environment.owner.kind !== 'resident' || !fixtureResidents.has(environment.owner.id)) continue
        if (environment.provider === 'docker') {
          for (const volume of environment.volumes) {
            if (volume.scope === 'owner') volumes.add(volumeNameOf('orsus', environment.id, volume))
          }
        }
        if (environment.state !== 'destroyed') await host.ctx.environments.destroyEnv(environment.id)
      }
      if (volumes.size > 0) {
        const runtime = await host.ctx.environments.probeRuntimeAvailability()
        const socketPath = runtime.providers.find(provider => provider.kind === 'docker')?.endpoint
        if (socketPath === undefined) throw new Error('The fixture Docker runtime did not report its socket for volume cleanup')
        const engine = new EngineClient({ socketPath, apiVersion: '', requestTimeoutMs: 30_000 })
        for (const volume of volumes) await engine.removeVolume(volume)
      }
    } finally { await host.close() }
  }
})
