/** Follow a real channel delivery from mention to resident reply, run actions, and persisted Space data. */
import { fileURLToPath } from 'node:url'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/dsh-llm'
import { DutyId, TopicKey, knowledgeAssistantCharter } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-space-chat'
import type {} from '@moonweaveai/dsh-permission-presets'
import type {} from '@moonweaveai/dsh-user-approval'
import { channelAttachmentName, checkChannelAttachment } from './channel-attachment.ts'
import { launchWebScaffold, readPersistedEvents, webSnapshotMode } from './scaffold.ts'
import { openSpaceMembers, signInSpaceMember } from './space-sign-in.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const providerId = 'channel-duty-fixture'
const workReply = 'Duty response recorded the readiness check.'
const request = 'Please respond in this channel with the release readiness check.'
const requestForTask = 'Track the final release checklist in the Space.'
const residentName = 'Readiness agent'
const handoffName = 'Handoff agent'
const supervisorName = 'Release supervisor'
const freezeReason = 'Release check completed'
const approvalName = 'Release coordinator'
const approvalRequest = 'Please write a release sign-off file.'
const approvalFile = 'channel-approval.txt'
const approvalCall = ToolCallId('channel_fixture_write')
const approvalExplanation = 'The release sign-off needs write access for one workspace file.'

class ChannelDutyModel extends LlmAdapter {
  private readonly triaged = new Set<string>()

  override async listModels(provider: string) { return [{ provider, id: 'script', name: 'Channel duty script' }] }
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: 'Channel duty script' }
  }
  override async *stream({ messages }: GenerateOptions): AsyncIterable<StreamChunk> {
    // Runtime and time context are user messages too, so a turn's input is every user message since the last reply.
    const prompt = messages.slice(messages.findLastIndex(message => message.role === 'assistant') + 1)
      .filter(message => message.role === 'user')
      .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
    const triage = prompt.includes('Decide whether each candidate trigger')
    // The triage prompt quotes the channel message, so only a work turn answers the request with a tool call.
    if (!triage && prompt.includes(approvalRequest) && !messages.some(message => message.role === 'tool')) {
      const args = JSON.stringify({
        command: `printf '%s\\n' 'Release approved' > ${approvalFile}`,
        description: 'Write the release sign-off',
        sandbox_permissions: 'workspace-write',
        justification: approvalExplanation,
      })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: approvalCall, name: 'bash', argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: approvalCall, name: 'bash', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    let text = workReply
    if (triage) {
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

const packages = ['resident', 'duty', 'human-inbox', 'client-ui-home-inbox', 'space-peer-auth', 'org', 'agent-bus', 'space-chat', 'client-ui-space-chat']

it.skipIf(webSnapshotMode() === 'record')('operates channel runs, rejects a tool request in Inbox, and revokes attachment access', async () => {
  const host = await launchWebScaffold({
    profile: { hmr: false, packages: [] },
    extraOverlayPath: ['./pin-browse-picker.overlay.yml', './channel-duty.overlay.yml']
      .map(path => fileURLToPath(new URL(path, import.meta.url))),
    extraInstallAnchors: packages.map(name => fileURLToPath(new URL(`../../../packages/experimental/${name}/package.json`, import.meta.url))),
  })
  onTestFinished(() => host.close())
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
  const resident = await provision(residentName, 'release-response')
  const handoff = await provision(handoffName, 'release-handoff')
  const approverResident = await provision(approvalName, 'release-signoff')
  const supervisorMember = { kind: 'human', principal: supervisor.principalId } as const
  const channel = await ctx.spaceChat.createChannel({ scope: { kind: 'space', ref: space.id }, topic: 'Release readiness and handoff',
    members: [viewer, supervisorMember,
      { kind: 'agent', resident: resident.id }, { kind: 'agent', resident: handoff.id }] })
  const { message: taskSource } = await ctx.spaceChat.postMessage(supervisorMember, { channelId: channel.id, content: requestForTask })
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
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 })
  const sidebar = page.getByRole('navigation', { name: 'Workspace navigation' })
  await sidebar.waitFor({ timeout: 30_000 })
  await openSpaceMembers(page, 'Channel duty QA')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const login = page.getByRole('dialog', { name: `Sign in to ${space.title}`, exact: true })
  await login.getByRole('textbox', { name: 'Email or member name', exact: true }).fill(name)
  await login.getByLabel('Password', { exact: true }).fill(password)
  const bound = page.waitForResponse(response => new URL(response.url()).pathname === '/api/space-peer.bind' && response.ok())
  await login.getByRole('button', { name: 'Sign in', exact: true }).click()
  await bound
  await login.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Messages', exact: true }).click()
  const channels = page.getByRole('navigation', { name: 'Channels', exact: true })
  const openChannel = channels.getByRole('button', { name: `Open ${space.title}`, exact: true })
  await openChannel.click()
  const screenshots = process.env['DSH_DUTY_SCREENSHOTS']
  const shot = async (state: string, target = page) => {
    if (screenshots !== undefined) await target.screenshot({ path: join(screenshots, `${state}.png`), animations: 'disabled' })
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('@')
  const mentions = page.getByRole('list', { name: 'Mention a resident', exact: true })
  await mentions.getByRole('button', { name: residentName, exact: true }).waitFor()
  await shot('D5-03-mention')
  await mentions.getByRole('button', { name: residentName, exact: true }).click()
  const targetedRequest = `@agent:${resident.id} ${request}`
  await composer.press('End')
  await composer.pressSequentially(request)
  expect(await composer.inputValue()).toBe(targetedRequest)
  const postedResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chatPage/post', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  expect(await (await postedResponse).json()).toMatchObject({ result: { ok: true, value: {
    deliveries: expect.arrayContaining([expect.objectContaining({ status: 'delivered', resident: expect.objectContaining({ id: resident.id }) as object })]) as object[],
  } } })
  const posted = () => ctx.spaceChat.messages(channel.id, viewer).find(row => row.content === targetedRequest)
  await expect.poll(() => posted()?.runs?.[0], { timeout: 15_000 }).toMatchObject({
    resident: resident.id, via: 'duty',
  })
  const run = posted()?.runs?.[0]
  const thread = ctx.residents.threads(resident.id).find(row => row.sessionId === run?.sessionId)
  if (thread === undefined) throw new Error('The native channel thread was not persisted.')
  expect(thread.topicKey).toBe(`chat:${channel.id}`)
  await expect.poll(async () => (await readPersistedEvents(host, thread.sessionId))
    .filter(row => row.type === 'assistant/message').at(-1)?.data.message.content, { timeout: 15_000 })
    .toContainEqual({ type: 'text', text: workReply })
  try {
    await page.getByText(workReply, { exact: true }).waitFor()
  } catch (error) {
    await saveFailureShot(page, 'channel-duty-transcript')
    throw error
  }
  const releaseRun = page.getByRole('region', { name: `${residentName}’s run`, exact: true })
  await shot('D5-03-reply')
  await releaseRun.getByRole('button', { name: 'Open run', exact: true }).click()
  const runSheet = page.getByRole('dialog', { name: `${residentName}’s run`, exact: true })
  await runSheet.getByText(workReply, { exact: true }).waitFor()
  await shot('D5-03-run')
  await runSheet.getByRole('button', { name: 'Close run', exact: true }).click()

  const log = page.getByRole('log', { name: new RegExp(space.title) })
  const source = log.getByRole('listitem').filter({ hasText: requestForTask })
  await source.hover()
  await shot('D5-01-thread')
  await source.getByRole('button', { name: 'Convert to task', exact: true }).click()
  await source.getByText(/^Task .+ created\.$/).waitFor()
  const linkedTask = ctx.spaceChat.messages(channel.id, viewer).find(row => row.id === taskSource.id)?.refs.find(ref => ref.kind === 'task')
  if (linkedTask === undefined) throw new Error('The converted channel message is missing its task link.')
  expect(ctx.spaceRegistry.getPage(linkedTask.id)).toMatchObject({ spaceId: space.id, kind: 'task', title: requestForTask })
  await shot('D5-01-converted')

  const menu = releaseRun.getByRole('button', { name: 'Agent actions', exact: true })
  const operation = (name: string) => page.getByRole('menuitem', { name, exact: true })
  const confirmation = (name: string) => page.getByRole('dialog', { name, exact: true })
  const reassignTitle = 'Reassign this work'
  const escalateTitle = 'Escalate this request'
  const freezeTitle = `Freeze ${residentName}’s run?`
  await page.setViewportSize({ width: 390, height: 844 })
  const channelHeading = page.getByRole('heading', { name: space.title, exact: true })
  expect(await channelHeading.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)))
    .toBeLessThanOrEqual(2)
  await menu.click()
  const freezeOption = operation('Freeze')
  await freezeOption.waitFor()
  const placement = await freezeOption.boundingBox()
  if (placement === null) throw new Error('The action menu did not open at phone width.')
  expect(placement.x).toBeGreaterThanOrEqual(0)
  expect(placement.x + placement.width).toBeLessThanOrEqual(390)
  expect(placement.y + placement.height).toBeLessThanOrEqual(844)
  await shot('D5-02-actions-phone')
  await channelHeading.click()
  await freezeOption.waitFor({ state: 'detached' })
  for (const [action, title] of [['Reassign', reassignTitle], ['Escalate', escalateTitle], ['Freeze', freezeTitle]] as const) {
    await menu.click()
    await operation(action).click()
    const dialog = confirmation(title)
    const confirm = dialog.getByRole('button', { name: action, exact: true })
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
    await confirm.waitFor()
    const bounds = await dialog.boundingBox()
    if (bounds === null) throw new Error(`Missing ${action} confirmation at phone width.`)
    expect(Math.abs(bounds.x + bounds.width / 2 - 195)).toBeLessThanOrEqual(2)
    for (const control of [confirm, cancel]) {
      const position = await control.boundingBox()
      if (position === null) throw new Error(`A ${action} confirmation button is missing.`)
      expect(position.x).toBeGreaterThanOrEqual(0)
      expect(position.x + position.width).toBeLessThanOrEqual(390)
      expect(position.y).toBeGreaterThanOrEqual(0)
      expect(position.y + position.height).toBeLessThanOrEqual(844)
    }
    await shot(`D5-02-${action.toLowerCase()}-phone`)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    expect(await menu.evaluate(node => node === document.activeElement)).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await menu.click()
  await operation('Reassign').waitFor()
  await shot('D5-02-actions')
  await page.keyboard.press('Escape')
  await operation('Reassign').waitFor({ state: 'detached' })
  expect(await menu.evaluate(node => node === document.activeElement)).toBe(true)
  await menu.click()
  await operation('Reassign').click()
  const reassign = confirmation(reassignTitle)
  await reassign.getByRole('combobox', { name: 'New owner', exact: true }).selectOption({ label: handoffName })
  await shot('D5-02-reassign-confirm')
  await reassign.getByRole('button', { name: 'Reassign', exact: true }).click()
  await releaseRun.getByText(`Handed the original request to ${handoffName}. The original transcript is preserved.`, { exact: true }).waitFor()
  await expect.poll(() => posted()?.runs).toEqual([
    expect.objectContaining({ resident: resident.id, via: 'duty' }),
    expect.objectContaining({ resident: handoff.id, via: 'duty' }),
  ])
  await shot('D5-02-reassigned')
  await menu.click()
  await operation('Escalate').click()
  const escalate = confirmation(escalateTitle)
  await escalate.waitFor()
  await shot('D5-02-escalate-confirm')
  await escalate.getByRole('button', { name: 'Escalate', exact: true }).click()
  await releaseRun.getByText(`Sent to ${supervisorName}’s inbox.`, { exact: true }).waitFor()
  expect(ctx.humanInbox.list(supervisor.principalId, undefined, { limit: 10 }).items)
    .toEqual([expect.objectContaining({ body: expect.stringContaining(request) as string })])
  await shot('D5-02-escalated')
  await menu.click()
  await operation('Freeze').click()
  const freeze = confirmation(freezeTitle)
  const freezeAction = freeze.getByRole('button', { name: 'Freeze', exact: true })
  await freezeAction.waitFor()
  expect(await freezeAction.isEnabled()).toBe(false)
  await freeze.getByLabel('Reason for freezing', { exact: true }).fill(freezeReason)
  await shot('D5-02-freeze-confirm')
  await freezeAction.click()
  await releaseRun.getByText('Thread frozen.', { exact: true }).waitFor()
  await releaseRun.getByText(`Frozen: ${freezeReason}`, { exact: true }).waitFor()
  expect(ctx.residentControls.isFrozen(thread.sessionId)).toBe(true)
  await shot('D5-02-frozen')
  const approvalChannelName = 'release-sign-off'
  const approvalChannel = await ctx.spaceChat.createChannel({
    scope: { kind: 'group', ref: approvalChannelName }, topic: 'Release sign-off',
    members: [viewer, supervisorMember, { kind: 'agent', resident: approverResident.id }],
  })
  await ctx.residents.amendCharter(approverResident.id, {
    duties: [{ id: DutyId('release-signoff'), kind: 'respond', triggers: [{ kind: 'chat', config: { ref: approvalChannel.id } }],
      procedure: 'Write the release sign-off file when requested.', output: 'message', autonomy: 0,
      topicKey: { template: 'default-work-topic' }, cooldownMs: 0, maxActivationsPerDay: 5 }],
  }, approverResident.charterRevision)
  const approvalAgent = await ctx.residents.openThread(approverResident.id, TopicKey(`chat:${approvalChannel.id}`))
  ctx.permissionPresets.set(approvalAgent.session, 'read-only')
  const supervisorPage = await newEnglishPage(browser, 900)
  let watchingApprovals = false
  supervisorPage.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return
      const frame = JSON.parse(payload) as { readonly type?: string; readonly endpoint?: string }
      if (frame.type === 'open' && frame.endpoint === 'inbox/watchApprovals') watchingApprovals = true
    })
  })
  await supervisorPage.setViewportSize({ width: 1440, height: 900 })
  await supervisorPage.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 })
  await signInSpaceMember(supervisorPage, { space: space.title, name: supervisorName, password, bindPeer: true })
  const panels = supervisorPage.getByRole('navigation', { name: 'Global panels', exact: true })
  await panels.getByRole('button', { name: 'Messages', exact: true }).click()
  await supervisorPage.getByRole('button', { name: `Open ${approvalChannelName}`, exact: true }).click()
  await expect.poll(() => watchingApprovals, { timeout: 15_000 }).toBe(true)
  await channels.getByRole('button', { name: 'Refresh', exact: true }).click()
  await channels.getByRole('button', { name: `Open ${approvalChannelName}`, exact: true }).click()
  await composer.fill(`@agent:${approverResident.id} ${approvalRequest}`)
  const approvalPost = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chatPage/post')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  expect(await (await approvalPost).json()).toMatchObject({ result: { ok: true, value: {
    deliveries: expect.arrayContaining([expect.objectContaining({ status: 'delivered', mode: 'activated' })]) as object[],
  } } })
  const readApprovalEvents = () => readPersistedEvents(host, approvalAgent.id)
  const findRequest = async () => (await readApprovalEvents())
    .find(event => event.type === 'approval/asked' && event.data.callId === approvalCall)
  await expect.poll(findRequest, { timeout: 15_000 }).toBeDefined()
  const pendingRequest = await findRequest()
  if (pendingRequest?.type !== 'approval/asked') throw new Error('The native Session did not record a tool approval request.')
  const approvalItem = () => ctx.humanInbox.list(supervisor.principalId, undefined, { limit: 10 }).items
    .find(item => item.kind === 'approval' && item.basis.trigger === `tool call ${approvalCall}`)
  await expect.poll(approvalItem, { timeout: 15_000 }).toMatchObject({ title: 'Approve bash', state: 'open' })
  const openInbox = supervisorPage.getByRole('button', { name: 'Open Inbox', exact: true })
  await openInbox.waitFor({ timeout: 15_000 })
  await shot('D5-approval-pending', supervisorPage)
  await openInbox.click()
  await supervisorPage.getByRole('button', { name: /^Approve bash, from /u }).click()
  await supervisorPage.getByRole('heading', { name: 'Approve bash', exact: true }).waitFor()
  await supervisorPage.getByText(approvalExplanation, { exact: false }).waitFor()
  await shot('D5-approval-inbox', supervisorPage)
  await supervisorPage.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect.poll(async () => (await readApprovalEvents())
    .find(event => event.type === 'approval/decided' && event.data.id === pendingRequest.data.id),
  { timeout: 15_000 }).toMatchObject({ data: { outcome: 'rejected' } })
  await expect(stat(join(host.workspaceCwd, approvalFile))).rejects.toMatchObject({ code: 'ENOENT' })
  await openChannel.click()
  const blobUrl = await checkChannelAttachment(page, process.env['DSH_ALIGNMENT_SCREENSHOTS'] ?? screenshots).catch(async (error: unknown) => {
    await saveFailureShot(page, 'channel-duty-attachment')
    throw error
  })
  await ctx.spaceRegistry.removeMember(space.id, 'owner', principalId)
  await page.getByRole('dialog', { name: channelAttachmentName }).waitFor({ state: 'detached' })
  expect(await page.evaluate(async url => fetch(url).then(() => true, () => false), blobUrl)).toBe(false)
})
