/** Space creation review and protected deletion through the shipped Web client. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/orsus-api-space-controller'
import type { spacePublicDocuments } from '@moonweaveai/orsus-space'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { REPO_ROOT, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

it('reviews a new Space and restores a deleted Space without restoring its public links', async () => {
  const scaffold = await launchWebScaffold({})
  try {
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: '交付证据' })
    const { principalId } = await spaceRegistry.inviteMember(space.id, 'owner', '审阅人', 'member', 'isolated-test-password')
    // An invited owner publishes the link: a local-owner principal would need the experimental binding to sign the browser in as it.
    const publisher = await spaceRegistry.inviteMember(space.id, 'owner', '发布人', 'owner', 'isolated-test-password')
    const text = 'Retained revision for the deletion test.'
    const { page: retainedPage } = await spaceController.createPage({ spaceId: space.id, actorId: 'owner', title: '交付记录',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text })
    // The profile loads its own module instance of the registry, so its Host-only symbol is read from that instance.
    let registryType = Object.getPrototypeOf(spaceRegistry) as object | null
    let ledgerKey: symbol | undefined
    while (registryType !== null && ledgerKey === undefined) {
      ledgerKey = Object.getOwnPropertySymbols(registryType).find(key => key.description === 'spacePublicDocuments')
      registryType = Object.getPrototypeOf(registryType) as object | null
    }
    if (ledgerKey === undefined) throw new Error('The Space registry exposes no publication ledger')
    const links = spaceRegistry[ledgerKey as typeof spacePublicDocuments]()
    const publication = await links.publish(retainedPage.id, retainedPage.headRevisionId, retainedPage.title,
      { spaceId: space.id, principalId: publisher.principalId }, () => {})
    expect(links.read(publication.token)?.text).toBe(text)
    const memberCanList = () => spaceRegistry.visibleSpaces(principalId, true).some(item => item.id === space.id)
    expect(memberCanList()).toBe(true)

    const out = join(REPO_ROOT, '.artifacts', 'space-settings')
    await mkdir(out, { recursive: true })
    const browser = await chromium.launch({ headless: true })
    let active: Page | undefined
    try {
      const page = await browser.newPage({ locale: ZH_BROWSER_LOCALE, viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
      active = page
      const tripwire = watchConsole(page)
      let deleteRequests = 0
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/space/deleteSpace') deleteRequests++
      })
      const capture = (name: string) => page.screenshot({ path: join(out, `${name}.png`), animations: 'disabled' })
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'domcontentloaded' })
      const switcher = page.getByRole('button', { name: /^切换空间 · / })
      await switcher.click()
      await page.getByRole('menuitemradio', { name: new RegExp(`^${space.title}`, 'u') }).click()
      await switcher.click()
      await page.getByRole('menuitem', { name: '空间设置', exact: true }).click()
      await page.getByRole('tab', { name: '危险操作', exact: true }).click()
      const danger = page.getByRole('region', { name: '删除此空间', exact: true })
      const deleteAction = danger.getByRole('button', { name: '删除空间', exact: true })
      /** Computed ink and fill of a button next to the resolved danger roles. */
      type Paint = { ink: string; fill: string; quietInk: string; solidFill: string }
      const dangerPaint = (button: Locator): Promise<Paint> => button.evaluate((node) => {
        const resolve = (role: string): string => {
          const probe = document.createElement('span')
          probe.style.color = `var(${role})`
          node.append(probe)
          const color = getComputedStyle(probe).color
          probe.remove()
          return color
        }
        const { color: ink, backgroundColor: fill } = getComputedStyle(node)
        return { ink, fill, quietInk: resolve('--dsw-danger-fg'), solidFill: resolve('--dsw-danger-solid') }
      })
      // On the page the action is quiet red text; only the button that confirms the deletion is filled.
      // The action starts disabled until the signed-in role is known, and its ink fades to red once enabled.
      await expect.poll(async () => {
        const quiet = await dangerPaint(deleteAction)
        return { red: quiet.ink === quiet.quietInk, fill: quiet.fill }
      }).toEqual({ red: true, fill: 'rgba(0, 0, 0, 0)' })
      await capture('danger-zone')
      await deleteAction.click()
      const dialog = page.getByRole('dialog', { name: `删除${space.title}？`, exact: true })
      await dialog.getByText('此空间将立即从成员导航中隐藏', { exact: true }).waitFor()
      await dialog.getByText('通知显示时可选择「撤销」，恢复空间及其中的内容。已发布的链接仍会失效。', { exact: true }).waitFor()
      const name = dialog.getByRole('textbox', { name: `输入${space.title}以确认`, exact: true })
      const submit = dialog.getByRole('button', { name: '删除空间', exact: true })
      expect(await submit.isDisabled()).toBe(true)
      await capture('delete-confirmation')
      await name.fill(`${space.title} `)
      await name.press('Enter')
      await dialog.getByRole('status').getByText('请按显示的名称完整输入', { exact: true }).waitFor()
      expect(await name.getAttribute('aria-invalid')).toBe('true')
      expect(await submit.isDisabled()).toBe(true)
      expect(deleteRequests).toBe(0)
      expect(memberCanList()).toBe(true)
      await capture('delete-name-mismatch')
      await name.fill(space.title)
      expect(await submit.isEnabled()).toBe(true)
      // The fill fades in once the button is enabled.
      await expect.poll(async () => {
        const solid = await dangerPaint(submit)
        return solid.fill === solid.solidFill
      }).toBe(true)
      await dialog.getByRole('button', { name: '取消', exact: true }).last().click()
      await dialog.waitFor({ state: 'detached' })
      expect(deleteRequests).toBe(0)
      expect(memberCanList()).toBe(true)
      await capture('delete-cancelled')
      await deleteAction.click()
      expect(await name.inputValue()).toBe('')
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).not.toBeNull()
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
      await capture('delete-confirmation-dark-narrow')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.emulateMedia({ colorScheme: 'light' })
      await expect.poll(() => page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull()
      await name.fill(space.title)
      await submit.click()
      const undo = page.getByRole('button', { name: '撤销', exact: true })
      await undo.waitFor()
      expect(deleteRequests).toBe(1)
      expect(memberCanList()).toBe(false)
      expect(spaceRegistry.getSpace(space.id)).toMatchObject({ archived: true, deleted: { wasArchived: false } })
      expect(links.read(publication.token)).toBeUndefined()
      // Disabling animations would finish the Undo toast's fade and withdraw its action.
      await page.screenshot({ path: join(out, 'delete-undo.png') })
      await undo.click()
      await expect.poll(memberCanList).toBe(true)
      expect(spaceRegistry.getSpace(space.id)).toMatchObject({ archived: false, deleted: null })
      expect(spaceRegistry.resolveReadableRevision(retainedPage.id, principalId)?.text).toBe(text)
      expect(links.read(publication.token)).toBeUndefined()

      await switcher.click()
      await page.getByRole('menuitem', { name: '创建空间', exact: true }).click()
      const wizard = page.getByRole('form', { name: '创建空间', exact: true })
      const title = '审阅工作室'
      await wizard.getByRole('textbox', { name: '空间名称', exact: true }).fill(title)
      await wizard.getByRole('button', { name: '继续', exact: true }).click()
      await wizard.getByPlaceholder('这个空间用来做什么？', { exact: true }).fill('整理每次发布的审阅材料。')
      await wizard.getByRole('button', { name: '继续', exact: true }).click()
      await wizard.getByText('名称、图标、强调色和用途都可在空间设置中更改。', { exact: true }).waitFor()
      await wizard.getByText('整理每次发布的审阅材料。', { exact: true }).waitFor()
      await wizard.getByText('所有者', { exact: true }).waitFor()
      expect(spaceRegistry.listSpaces().find(item => item.title === title)).toBeUndefined()
      await capture('wizard-review')
      await wizard.getByRole('button', { name: '创建空间', exact: true }).click()
      await page.getByRole('heading', { name: `${title} 已就绪`, exact: true }).waitFor()
      expect(spaceRegistry.listSpaces().filter(item => item.title === title)).toMatchObject([{ settings: { purpose: '整理每次发布的审阅材料。' } }])
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      if (active !== undefined) await saveFailureShot(active, 'web-e2e-space-settings')
      throw error
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})
