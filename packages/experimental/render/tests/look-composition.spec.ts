/**
 * Real composition: the model looks at a workspace image through the agent loop, the image is logged and visible in the next
 * request, a path outside the workspace is refused without naming the Host, and the visual-check skill is published and withdrawn
 * with the plugin.
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, ToolCallId, createUserMessage } from '@moonweaveai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import { bootComposition } from './composition.ts'
import type { Composition } from './composition.ts'
import { ScriptedProcesses } from './support.ts'
import { solid } from './look-support.ts'
import { VISUAL_CHECK_SKILL, visualCheckSkill } from '../src/index.ts'

class EnvironmentProcesses extends ScriptedProcesses<undefined> {
  constructor(ctx: ConstructorParameters<typeof ScriptedProcesses>[0]) {
    super(ctx, undefined, () => ({}))
  }
}

const CALLS = [
  '{"target":"chart.png","size":16}',
  '{"target":"../outside.png"}',
]

class LookModel extends LlmAdapter {
  requests: GenerateOptions[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const call = CALLS[this.requests.length - 1]
    if (call !== undefined) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(`look-${this.requests.length}`), name: 'look', arguments: call } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Checked.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

let booted: Composition | undefined
afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('look through the real Loader', () => {
  it('logs the image the model looked at, shows it in the next request, and refuses a path outside the workspace', async () => {
    booted = await bootComposition(EnvironmentProcesses, ['  config:', '    world: realm'])
    await writeFile(join(booted.workspace, 'chart.png'), await solid(64, 32))
    await writeFile(join(booted.workspace, '..', 'outside.png'), await solid(8, 8))
    const model = new LookModel()
    booted.context.llm.registerAdapter(['fixture'], model)
    const agent = await booted.context.agentLoop.create(SessionId('look-loader'), { provider: 'fixture', model: 'vision' }, { cwd: booted.workspace })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check chart.png.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(model.requests).toHaveLength(3)

    const schema = booted.context.tools.schemas().find(tool => tool.name === 'look')
    expect(schema?.description).toContain('render:<name>')

    const events = agent.session.snapshotEvents()
    const first = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'look-1')
    if (first?.type !== 'tool/result') throw new Error('missing look result')
    const image = first.data.message.content.find(block => block.type === 'image')
    if (image?.type !== 'image') throw new Error('missing image block')
    expect(image.attachment).toMatchObject({ mediaType: 'image/png', width: 16, height: 8, name: 'chart.png' })
    expect((await booted.context.attachments.readImage(image.attachment)).ref.attachmentId).toBe(image.attachment.attachmentId)
    expect(JSON.stringify(first.data.message.content)).toContain('file chart.png: showing 16x8 px (full size 64x32 px)')
    expect(JSON.stringify(model.requests[1]?.messages)).toContain(image.attachment.attachmentId)

    const second = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'look-2')
    if (second?.type !== 'tool/result') throw new Error('missing refused look result')
    expect(second.data.message.isError).toBe(true)
    expect(JSON.stringify(second.data.message.content)).toContain('outside the Session workspace')
    expect(JSON.stringify(second.data.message.content)).not.toContain(booted.workspace)
  })

  it('publishes the visual-check skill with the configured round limit and withdraws it with the plugin', async () => {
    booted = await bootComposition(EnvironmentProcesses, ['  config:', '    world: realm', '    look:', '      maxRounds: 5'])
    const skill = await booted.context.skills.get(VISUAL_CHECK_SKILL)
    expect(skill?.content).toContain('Stop after 5 rounds')
    expect(skill?.content).not.toContain('{{maxRounds}}')
    expect(skill?.description).toContain('Check a diagram, chart, page')
    expect(skill?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
    const entry = [...booted.context.loader.entries()].find(candidate => candidate.options.name === 'cordis:@moonweaveai/dsh-experimental-render')
    await entry?.fiber?.dispose()
    expect(await booted.context.skills.get(VISUAL_CHECK_SKILL)).toBeUndefined()
  })
})

describe('visualCheckSkill', () => {
  const FILE = '---\nname: check-your-visual-work\ndescription:  Look before you deliver.  \n---\n\nStop after {{maxRounds}} rounds, then {{maxRounds}}.\n'

  it('substitutes every round placeholder and trims the description', () => {
    const skill = visualCheckSkill({ maxRounds: 4 }, () => FILE)
    expect(skill).toMatchObject({ name: VISUAL_CHECK_SKILL, description: 'Look before you deliver.', content: 'Stop after 4 rounds, then 4.' })
  })

  it('reads the file shipped with the package by default', () => {
    expect(visualCheckSkill({ maxRounds: 2 }).content).toContain('Stop after 2 rounds')
  })

  it('fails loud for a file without a description or a round limit', () => {
    expect(() => visualCheckSkill({ maxRounds: 3 }, () => 'no frontmatter')).toThrow(/no frontmatter description/u)
    expect(() => visualCheckSkill({ maxRounds: 3 }, () => '---\nname: x\n---\nbody')).toThrow(/no frontmatter description/u)
    expect(() => visualCheckSkill({ maxRounds: 3 }, () => '---\ndescription: d\n---\nno limit')).toThrow(/\{\{maxRounds\}\}/u)
  })
})
