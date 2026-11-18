/** Exercise the opt-in organization pages through the generated Web Remote and the verified Space peer. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox'
import type {} from '@moonweaveai/dsh-experimental-space-chat'
import type {} from '../../../packages/experimental/signals/src/index.ts'
import { spacePeerProofHeader } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const packages = [
  'resident', 'duty', 'human-inbox', 'space-peer-auth', 'client-ui-home-inbox',
  'org', 'agent-bus', 'space-chat', 'client-ui-space-chat',
  'workforce', 'objectives', 'signals', 'automations', 'client-ui-goals-dashboards',
]

it('opens organization panels and sends decisions as the signed-in Space member', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const scaffold = await launchWebScaffold({
    profile: { hmr: false, packages: [] },
    extraOverlayPath: fileURLToPath(new URL('./org-remotes.overlay.yml', import.meta.url)),
    extraInstallAnchors: packages.map(name =>
      fileURLToPath(new URL(`../../../packages/experimental/${name}/package.json`, import.meta.url))),
  })
  try {
    // The scaffold installs its route-only model after Loader startup. Duty resolves its model when mounted.
    const dutyPath = new URL('../../../packages/experimental/duty/lib/index.js', import.meta.url).href
    const duty: typeof import('@moonweaveai/dsh-experimental-duty') = await import(dutyPath)
    await scaffold.ctx.plugin(duty, duty.Config({ triageModel: 'cantilune-official/cantilune-v4-flash' }))
    await scaffold.ctx.loader.await()

    const { humanInbox, spaceRegistry, spaceChat } = scaffold.ctx
    const shotFolder = process.env['DSH_ALIGNMENT_SCREENSHOTS']
    const screenshot = async (page: Awaited<ReturnType<typeof newEnglishPage>>, name: string) => {
      if (shotFolder !== undefined) await page.screenshot({ path: join(shotFolder, `daily-${name}-product.png`) })
    }
    const space = await spaceRegistry.createSpace('Organization review')
    const radarEntry = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'org-test-goals-pages')
    if (radarEntry === undefined) throw new Error('Signal radar fixture Loader entry is absent')
    await radarEntry.update({ config: { spaceId: space.id, signals: { spaceId: space.id } } })
    await scaffold.ctx.loader.await()
    await scaffold.ctx.signals.ingestFeed({ sourceId: 'product-updates', id: 'release', title: 'Release validation complete' })
    const title = 'Review work'
    await spaceRegistry.createPage({
      spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Synthetic review.',
    })
    const name = 'Organization reviewer'
    const password = 'isolated-test-password'
    const { principalId } = await spaceRegistry.inviteMember(space.id, 'owner', name, 'member', password)
    const collaborator = await spaceRegistry.inviteMember(space.id, 'owner', 'Product teammate', 'member', password)
    const sender = { kind: 'human', principal: collaborator.principalId } as const
    const viewer = { kind: 'human', principal: principalId } as const
    const channel = await spaceChat.createChannel({ scope: { kind: 'group', ref: 'Product planning' }, members: [sender, viewer] })
    const firstMessage = await spaceChat.postMessage(sender, { channelId: channel.id, content: 'The rollout checklist is ready for review. Can you confirm the milestones for tomorrow?' })
    await spaceChat.postMessage(viewer, { channelId: channel.id, content: 'I reviewed the scope. I’ll confirm the final timing after the planning meeting.' })
    const otherSpace = await spaceRegistry.createSpace('Unrelated organization')
    const other = await spaceRegistry.inviteMember(otherSpace.id, 'owner', 'Other reviewer', 'member', password)
    const hiddenDraft = await humanInbox.post({
      kind: 'draft', from: { kind: 'human', principal: 'owner' }, to: [other.principalId],
      section: 'review', title: 'Private to another member', body: 'This content belongs to the other mailbox.',
      basis: {},
    })
    const draft = await humanInbox.post({
      kind: 'draft', from: sender, to: [principalId],
      section: 'review', title: 'Approve review', body: 'Confirm the synthetic report.',
      basis: { trigger: 'Organization review' },
    })
    await humanInbox.post({
      kind: 'reminder', from: { kind: 'human', principal: 'owner' }, to: [principalId],
      section: 'review', title: 'Private member note', body: 'This content requires the member lease.',
      basis: {},
    })
    await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      if (shotFolder !== undefined) await page.setViewportSize({ width: 1440, height: 900 })
      page.setDefaultTimeout(8_000)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const denied = await scaffold.hostFetch('/api/inbox/list', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'unbound-list', method: 'inbox/list', payload: { args: {} } }),
      })
      expect(denied.status).toBe(401)
      await page.getByRole('button', { name: 'Inbox', exact: true }).click()
      await page.getByText('Sign in as a Space member first.', { exact: true }).waitFor()
      expect(humanInbox.get(draft.id)?.state).toBe('open')
      await page.getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: title, exact: true }).click()
      await page.getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'Page menu', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'Members', exact: true }).click()
      await page.getByLabel('Member name', { exact: true }).fill(name)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.getByText(`Signed in as ${name}`, { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog', { name: 'Members', exact: true }).waitFor({ state: 'detached' })

      const [memberList] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/inbox/list'),
        page.getByRole('button', { name: 'Inbox', exact: true }).click(),
      ])
      expect(memberList.status()).toBe(200)
      const proof = await memberList.request().headerValue(spacePeerProofHeader)
      if (proof === null) throw new Error('The member list request carried no scoped peer proof')
      const guessed = await scaffold.hostFetch('/api/inbox/decide', {
        method: 'POST', headers: { 'content-type': 'application/json', [spacePeerProofHeader]: proof },
        body: JSON.stringify({
          type: 'client-request', rpcId: 'guessed-decision', method: 'inbox/decide',
          payload: { args: { request: { ids: [hiddenDraft.id, 'missing-draft'], decision: 'approved' } } },
        }),
      })
      expect(guessed.status).toBe(200)
      expect(await guessed.json()).toMatchObject({
        result: { ok: true, value: {
          settled: [], failed: [{ id: hiddenDraft.id, code: 'not-found' }, { id: 'missing-draft', code: 'not-found' }],
        } },
      })
      for (const [endpoint, request] of [
        ['inbox/setLater', { ids: [hiddenDraft.id], later: true }],
        ['inbox/reply', { id: hiddenDraft.id, body: 'This reply has no authorization.' }],
      ] as const) {
        const guessed = await scaffold.hostFetch('/api/' + endpoint, {
          method: 'POST', headers: { 'content-type': 'application/json', [spacePeerProofHeader]: proof },
          body: JSON.stringify({ type: 'client-request', rpcId: 'guessed-inbox-item', method: endpoint, payload: { args: { request } } }),
        })
        expect(guessed.status).toBe(200)
        expect(await guessed.json()).toMatchObject({
          result: { ok: true, value: { settled: [], failed: [{ id: hiddenDraft.id, code: 'not-found' }] } },
        })
      }
      expect(humanInbox.get(hiddenDraft.id)?.state).toBe('open')
      expect(await page.getByText(hiddenDraft.title, { exact: true }).count()).toBe(0)
      await page.getByRole('heading', { name: draft.title }).waitFor()
      await screenshot(page, 'inbox')
      await page.getByRole('button', { name: 'Later', exact: true }).click()
      await page.getByText('Moved to Later.', { exact: true }).waitFor()
      expect(humanInbox.get(draft.id)).toMatchObject({ state: 'open', deferredFor: [principalId] })
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await page.getByRole('heading', { name: draft.title }).waitFor()
      await page.getByRole('textbox', { name: 'Reply to sender' }).fill('The milestones are ready for review.')
      await page.getByRole('button', { name: 'Send reply', exact: true }).click()
      await page.getByText('Reply sent.', { exact: true }).waitFor()
      expect(humanInbox.list(collaborator.principalId, undefined, { limit: 10 }).items).toEqual([
        expect.objectContaining({ body: 'The milestones are ready for review.', from: viewer }),
      ])
      await page.getByRole('button', { name: 'Home', exact: true }).click()
      await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
      const capture = page.getByRole('textbox', { name: 'Quick capture' })
      await capture.waitFor()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j')
      await expect.poll(() => capture.evaluate(node => document.activeElement === node)).toBe(true)
      await page.getByRole('heading', { name: 'Today', exact: true }).click()
      const newSignals = page.getByRole('button', { name: 'New signals', exact: true })
      await newSignals.locator('xpath=../following-sibling::dd').getByText('1', { exact: true }).waitFor()
      await screenshot(page, 'home')
      await newSignals.click()
      await page.getByText('Release validation complete', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Home', exact: true }).click()
      await page.getByRole('button', { name: 'View details for Approve review', exact: true }).click()
      await page.getByRole('heading', { name: draft.title, exact: true }).waitFor()
      await page.getByRole('button', { name: 'Home', exact: true }).click()
      await page.getByRole('region', { name: 'Awaiting decision' }).getByRole('button', { name: 'Approve', exact: true }).click()
      await expect.poll(() => humanInbox.get(draft.id)?.state).toBe('approved')
      await page.getByRole('button', { name: 'Inbox', exact: true }).click()
      await page.getByRole('tab', { name: /^Cleared\s*1$/ }).waitFor()
      for (const [panel, body] of [
        ['Home', 'Nothing is due, and nothing is waiting for your decision.'],
        ['Planner', 'No unscheduled tasks.'],
      ] as const) {
        await page.getByRole('button', { name: panel, exact: true }).click()
        await page.getByText(body, { exact: true }).waitFor()
      }
      await expect.poll(() => page.locator('[data-mode="week"] [data-hour="8"]').count()).toBe(5)
      await screenshot(page, 'planner')
      await page.getByRole('button', { name: 'Chat', exact: true }).click()
      await page.getByText('The rollout checklist is ready for review.', { exact: false }).waitFor()
      await screenshot(page, 'chat')
      await page.getByRole('listitem').filter({ hasText: 'The rollout checklist is ready for review.' })
        .getByRole('button', { name: 'Reply', exact: true }).click()
      const composer = page.getByRole('textbox', { name: 'Message', exact: true })
      await composer.fill('The schedule is confirmed.')
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await page.getByRole('log').getByText('The schedule is confirmed.', { exact: true }).waitFor()
      await expect.poll(() => spaceChat.messages(channel.id, viewer)
        .find(message => message.content === 'The schedule is confirmed.')?.refs)
        .toEqual([{ kind: 'message', id: firstMessage.message.id }])
      await page.getByRole('button', { name: 'Inbox', exact: true }).click()
      await page.getByRole('tab', { name: /^All/ }).click()
      const privateNote = page.getByRole('button', { name: /^Private member note, from/ })
      await privateNote.waitFor()
      await spaceRegistry.removeMember(space.id, 'owner', principalId)
      await privateNote.waitFor({ state: 'detached' })
      await page.getByText('Sign in as a Space member first.', { exact: true }).waitFor()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
