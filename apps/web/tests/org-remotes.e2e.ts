/** Exercise the opt-in organization pages through the generated Web Remote and the verified Space peer. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox'
import { spacePeerProofHeader } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const packages = [
  'resident', 'duty', 'human-inbox', 'space-peer-auth', 'client-ui-home-inbox',
]

it('mounts Home, Inbox, and Planner Remotes and sends decisions as the signed-in Space member', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const scaffold = await launchWebScaffold({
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

    const { humanInbox, spaceRegistry } = scaffold.ctx
    const space = await spaceRegistry.createSpace('Organization review')
    const title = 'Review work'
    await spaceRegistry.createPage({
      spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Synthetic review.',
    })
    const name = 'Organization reviewer'
    const password = 'isolated-test-password'
    const { principalId } = await spaceRegistry.inviteMember(space.id, 'owner', name, 'member', password)
    const otherSpace = await spaceRegistry.createSpace('Unrelated organization')
    const other = await spaceRegistry.inviteMember(otherSpace.id, 'owner', 'Other reviewer', 'member', password)
    const hiddenDraft = await humanInbox.post({
      kind: 'draft', from: { kind: 'human', principal: 'owner' }, to: [other.principalId],
      section: 'review', title: 'Private to another member', body: 'This content belongs to the other mailbox.',
      basis: {},
    })
    const draft = await humanInbox.post({
      kind: 'draft', from: { kind: 'human', principal: 'owner' }, to: [principalId],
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
      await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
      const people = page.getByRole('button', { name: 'People and responsibilities', exact: true })
      if (await people.count() !== 0) await people.click()
      await page.getByRole('button', { name: 'Members', exact: true }).click({ timeout: 10_000 })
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
      expect(humanInbox.get(hiddenDraft.id)?.state).toBe('open')
      const approve = page.getByRole('button', { name: 'Approve', exact: true })
      await approve.waitFor()
      expect(await page.getByText(hiddenDraft.title, { exact: true }).count()).toBe(0)
      await approve.click()
      await page.getByRole('tab', { name: /^Cleared\s*1$/ }).waitFor()
      expect(humanInbox.get(draft.id)?.state).toBe('approved')
      for (const [panel, body] of [
        ['Home', 'Nothing is due, and nothing is waiting for your decision.'],
        ['Planner', 'No unscheduled tasks.'],
      ] as const) {
        await page.getByRole('button', { name: panel, exact: true }).click()
        await page.getByText(body, { exact: true }).waitFor()
      }
      await page.getByRole('button', { name: 'Inbox', exact: true }).click()
      await page.getByRole('tab', { name: /^Other/ }).click()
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
