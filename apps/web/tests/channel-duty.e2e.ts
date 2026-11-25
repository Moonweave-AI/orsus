/** A delivered channel duty uses a real resident Session and appears in the channel transcript. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/dsh-llm'
import { DutyId, knowledgeAssistantCharter } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-space-chat'
import { channelAttachmentName, checkChannelAttachment } from './channel-attachment.ts'
import { launchWebScaffold, readPersistedEvents, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const providerId = 'channel-duty-fixture'
const workReply = 'Duty response recorded the readiness check.'
const request = 'Please respond in this channel with the release readiness check.'
const handoffName = 'Handoff agent'
const supervisorName = 'Release supervisor'
const freezeReason = 'Release check completed'

class ChannelDutyModel extends LlmAdapter {
  private readonly triaged = new Set<string>()

  override async listModels(provider: string) { return [{ provider, id: 'script', name: 'Channel duty script' }] }
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: 'Channel duty script' }
  }
  override async *stream({ messages }: GenerateOptions): AsyncIterable<StreamChunk> {
    const latest = messages.findLast(message => message.role === 'user')
    const prompt = latest?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
    let text = workReply
    if (prompt.includes('Decide whether each candidate trigger')) {
      const line = prompt.split('\n').find(row => row.startsWith('[{"dutyId"')) ?? '[]'
      const summaries = JSON.parse(line) as { dutyId: string; event: { id: string } }[]
      text = JSON.stringify({ decisions: summaries.map(({ dutyId, event }) => {
        const act = dutyId !== 'release-handoff' || this.triaged.has(event.id)
        this.triaged.add(event.id)
        return { eventId: event.id, dutyId, act, priority: 'normal', topicKey: 'model-chose-another-topic', reason: 'Respond in channel.' }
      }) })
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const packages = ['resident', 'duty', 'human-inbox', 'space-peer-auth', 'org', 'agent-bus', 'space-chat', 'client-ui-space-chat']

it.skipIf(webSnapshotMode() === 'record')('displays and operates a delivered channel duty and revokes attachment access', async () => {
  const host = await launchWebScaffold({
    profile: { hmr: false, packages: [] },
    extraOverlayPath: fileURLToPath(new URL('./channel-duty.overlay.yml', import.meta.url)),
    extraInstallAnchors: packages.map(name => fileURLToPath(new URL(`../../../packages/experimental/${name}/package.json`, import.meta.url))),
  })
  onTestFinished(host.close)
  const { ctx } = host
  ctx.effect(() => ctx.llm.registerAdapter([providerId], new ChannelDutyModel()), 'channel duty model fixture')
  await ctx.agentDefaultModel.saveSelection({ provider: providerId, model: 'script' })
  const dutyEntry = [...ctx.loader.entries()].find(entry => entry.options.id === 'channel-duty-admission')
  if (dutyEntry === undefined) throw new Error('Duty fixture was not composed by the Loader.')
  await dutyEntry.update({ disabled: false, config: { triageModel: `${providerId}/script` } })
  await ctx.loader.await()
  const space = await ctx.spaceRegistry.createSpace('Channel duty QA')
  const persona = await ctx.spaceRegistry.createPage({
    spaceId: space.id, title: 'Duty participant', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Channel-only duty.',
  })
  const name = 'Duty editor'
  const password = 'channel-duty-fixture-credential'
  const { principalId } = await ctx.spaceRegistry.inviteMember(space.id, 'owner', name, 'admin', password)
  const supervisor = await ctx.spaceRegistry.inviteMember(space.id, 'owner', supervisorName, 'member', password)
  const viewer = { kind: 'human', principal: principalId } as const
  const preset = (await ctx.agentPresets.list()).find(row => row.broken === undefined)
  if (preset === undefined) throw new Error('No runnable Agent preset is installed in the QA profile.')
  onTestFinished(ctx.residents.registerCharterResolver({
    hasPreset: async id => (await ctx.agentPresets.list()).some(preset => preset.id === id && preset.broken === undefined),
    hasHuman: id => ctx.spaceRegistry.listMembers(space.id).some(row => row.principalId === id && row.status === 'active'),
    verifyApproval(approval, page) {
      ctx.spaceRegistry.assertPageAction(page.pageId, approval.principal, 'write')
      return 'accepted'
    },
  }))
  const provision = (residentName: string, dutyId: string) => ctx.residents.provision({ name: residentName, charter: {
    ...knowledgeAssistantCharter({ presetId: preset.id, personaPage: { spaceId: space.id, pageId: persona.page.id }, pages: [] }),
    escalation: [{ kind: 'human', principal: supervisor.principalId }],
  } }, { kind: 'human', principal: 'owner', at: new Date(), requestId: dutyId })
  const resident = await provision('Readiness agent', 'release-response')
  const handoff = await provision(handoffName, 'release-handoff')
  const channel = await ctx.spaceChat.createChannel({ scope: { kind: 'group', ref: 'release-duty' },
    members: [viewer, { kind: 'human', principal: supervisor.principalId },
      { kind: 'agent', resident: resident.id }, { kind: 'agent', resident: handoff.id }] })
  for (const [agent, dutyId] of [[resident, 'release-response'], [handoff, 'release-handoff']] as const) {
    await ctx.residents.amendCharter(agent.id, {
      duties: [{ id: DutyId(dutyId), kind: 'respond', triggers: [{ kind: 'chat', config: { ref: channel.id } }],
        procedure: 'Reply in this channel when asked for release readiness.', output: 'message', autonomy: 0,
        topicKey: { template: 'default-work-topic' }, cooldownMs: 0, maxActivationsPerDay: 5 }],
    }, agent.charterRevision)
  }
  await ctx.workspaceRegistry.create(host.workspaceCwd)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  onTestFailed(async () => { await saveFailureShot(page, 'channel-duty') })
  page.setDefaultTimeout(8_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
  const sidebar = page.getByRole('navigation', { name: 'Workspace navigation' })
  await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Channel duty QA', exact: true }).click()
  await sidebar.getByRole('button', { name: 'Channel duty QA', exact: true }).click()
  await sidebar.getByRole('button', { name: 'Page menu', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Members', exact: true }).click()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const login = page.getByRole('dialog', { name: 'Sign in to your Space', exact: true })
  await login.getByRole('button', { name: 'Use an existing password', exact: true }).click()
  await login.getByRole('textbox', { name: 'Email or member name', exact: true }).fill(name)
  await login.getByLabel('Password', { exact: true }).fill(password)
  const bound = page.waitForResponse(response => new URL(response.url()).pathname === '/api/space-peer.bind' && response.ok())
  await login.getByRole('button', { name: 'Sign in', exact: true }).click()
  await bound
  await login.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Chat', exact: true }).click()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(request)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => ctx.spaceChat.messages(channel.id, viewer).find(row => row.content === request)?.runs?.[0]).toMatchObject({
    resident: resident.id, via: 'duty',
  })
  const run = ctx.spaceChat.messages(channel.id, viewer).find(row => row.content === request)?.runs?.[0]
  const thread = ctx.residents.threads(resident.id).find(row => row.sessionId === run?.sessionId)
  if (thread === undefined) throw new Error('The native channel thread was not persisted.')
  expect(thread.topicKey).toBe(`chat:${channel.id}`)
  await expect.poll(async () => (await readPersistedEvents(host, thread.sessionId))
    .filter(row => row.type === 'assistant/message').at(-1)?.data.message.content).toContainEqual({ type: 'text', text: workReply })
  try {
    await page.getByText(workReply, { exact: true }).waitFor()
  } catch (error) {
    await saveFailureShot(page, 'channel-duty-transcript')
    throw error
  }
  const screenshots = process.env['DSH_DUTY_SCREENSHOTS']
  const shot = async (state: string) => {
    if (screenshots !== undefined) await page.screenshot({ path: join(screenshots, `D5-02-${state}.png`) })
  }
  const releaseRun = page.getByRole('region', { name: /Readiness agent/ })
  const menu = releaseRun.getByRole('button', { name: 'Agent actions', exact: true })
  await menu.click()
  await shot('actions')
  await releaseRun.getByRole('button', { name: 'Reassign', exact: true }).click()
  await releaseRun.getByRole('combobox').selectOption({ label: handoffName })
  await releaseRun.getByRole('button', { name: 'Confirm', exact: true }).click()
  await releaseRun.getByText(`Handed the original request to ${handoffName}. The original transcript is preserved.`, { exact: true }).waitFor()
  await expect.poll(() => ctx.spaceChat.messages(channel.id, viewer).find(row => row.content === request)?.runs).toEqual([
    expect.objectContaining({ resident: resident.id, via: 'duty' }),
    expect.objectContaining({ resident: handoff.id, via: 'duty' }),
  ])
  await shot('reassigned')
  await menu.click()
  await releaseRun.getByRole('button', { name: 'Escalate', exact: true }).click()
  await releaseRun.getByRole('button', { name: 'Confirm', exact: true }).click()
  await releaseRun.getByText(`Sent to ${supervisorName}’s inbox.`, { exact: true }).waitFor()
  expect(ctx.humanInbox.list(supervisor.principalId, undefined, { limit: 10 }).items)
    .toEqual([expect.objectContaining({ body: expect.stringContaining(request) })])
  await shot('escalated')
  await menu.click()
  await releaseRun.getByRole('button', { name: 'Freeze', exact: true }).click()
  await releaseRun.getByLabel('Reason for freezing', { exact: true }).fill(freezeReason)
  await releaseRun.getByRole('button', { name: 'Confirm', exact: true }).click()
  await releaseRun.getByText('Thread frozen.', { exact: true }).waitFor()
  await releaseRun.getByText(`Frozen: ${freezeReason}`, { exact: true }).waitFor()
  expect(ctx.residentControls.isFrozen(thread.sessionId)).toBe(true)
  await shot('frozen')
  const blobUrl = await checkChannelAttachment(page, process.env['DSH_ALIGNMENT_SCREENSHOTS'] ?? screenshots).catch(async (error) => {
    await saveFailureShot(page, 'channel-duty-attachment')
    throw error
  })
  await ctx.spaceRegistry.removeMember(space.id, 'owner', principalId)
  await page.getByRole('dialog', { name: channelAttachmentName }).waitFor({ state: 'detached' })
  expect(await page.evaluate(async url => fetch(url).then(() => true, () => false), blobUrl)).toBe(false)
}, 60_000)
