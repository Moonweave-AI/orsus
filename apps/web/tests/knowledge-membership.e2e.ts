/** The optional organization Web layer answers questions only for its bound Space member. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { knowledgeAssistantCharter } from '@moonweaveai/orsus-experimental-resident'
import { spacePeerBindRoute } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { openSpaceMemberSignIn } from './space-sign-in.ts'
import { newEnglishPage } from './support.ts'

const orgProfile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
const password = 'knowledge-browser-fixture-password'
const excerpt = 'Browser evidence for the release readiness question.'

it.skipIf(webSnapshotMode() === 'record')('removes an open retrieved answer when the Host revokes membership', async () => {
  const host = await launchWebScaffold({
    extraOverlayPath: [
      fileURLToPath(new URL('cordis.patch.yml', orgProfile)),
      fileURLToPath(new URL('./explicit-member-sign-in.overlay.yml', import.meta.url)),
    ],
    extraInstallAnchors: [fileURLToPath(new URL('package.json', orgProfile))],
  })
  onTestFinished(() => host.close())
  const space = await host.ctx.spaceRegistry.createSpace('Knowledge browser evidence')
  const member = await host.ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Knowledge Reader', 'member', password)
  const evidence = await host.ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Release readiness', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: excerpt,
  })
  const persona = await host.ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Knowledge assistant', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
  })
  const disposeResolver = host.ctx.residents.registerCharterResolver({
    hasPreset: () => true, hasSkill: () => true, hasScope: () => true, hasHuman: () => true, verifyApproval: () => 'accepted',
  })
  onTestFinished(disposeResolver)
  await host.ctx.residents.provision({
    name: 'Knowledge Assistant',
    charter: knowledgeAssistantCharter({
      presetId: 'default', personaPage: { spaceId: space.id, pageId: persona.page.id },
      pages: [{ kind: 'space-page', id: evidence.page.id }],
    }),
  }, { kind: 'human', principal: 'owner', at: new Date(), requestId: 'browser-knowledge-charter' })

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.addInitScript(() => { Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }) })
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
  const form = await openSpaceMemberSignIn(page, space.title)
  await form.getByRole('textbox', { name: 'Email or member name', exact: true }).fill('Knowledge Reader')
  await form.getByLabel('Password', { exact: true }).fill(password)
  await Promise.all([
    page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === spacePeerBindRoute),
    form.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ])
  await form.waitFor({ state: 'detached' })
  // The account menu names the member once the sign-in has taken effect; a shortcut pressed earlier is lost.
  await page.getByRole('button', { name: 'Account menu', exact: true }).getByText('Knowledge Reader', { exact: true }).waitFor()
  await page.keyboard.press('Meta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true })
  await palette.getByRole('button', { name: 'Ask', exact: true }).click()
  const question = palette.getByRole('textbox', { name: 'Ask anything about this Space…', exact: true })
  await question.fill('release readiness')
  await question.press('Enter')
  const answer = palette.getByRole('status', { name: 'Answer', exact: true })
  await answer.getByText(excerpt).waitFor()
  await answer.getByRole('button', { name: 'Show source 1', exact: true }).click()
  const citations = palette.getByRole('list', { name: 'Citations', exact: true })
  await citations.getByText(excerpt, { exact: true }).waitFor()
  await palette.getByRole('button', { name: 'Save as page', exact: true }).click()
  await palette.getByRole('button', { name: 'Open page', exact: true }).waitFor()
  await palette.getByRole('button', { name: 'Make task', exact: true }).click()
  await palette.getByRole('button', { name: 'Open task', exact: true }).waitFor()
  const outputs = host.ctx.spaceRegistry.snapshot(space.id, member.principalId).pages
  const saved = outputs.find(item => item.title === 'Knowledge references')
  const task = outputs.find(item => item.title === 'Review knowledge references')
  if (saved === undefined) throw new Error('Knowledge page was not published')
  expect(saved.kind).toBe('content')
  expect(task).toMatchObject({ kind: 'task', status: 'draft', assigneeAgentId: null })
  const savedText = host.ctx.spaceRegistry.resolveReadableRevision(saved.id, member.principalId)?.text
  expect(typeof savedText).toBe('string')
  expect(savedText).not.toContain(excerpt)
  await host.ctx.spaceRegistry.removeMember(space.id, 'owner', member.principalId)
  await answer.waitFor({ state: 'detached' })
  await citations.waitFor({ state: 'detached' })
  expect(await palette.getByText(excerpt).count()).toBe(0)
}, 120_000)
