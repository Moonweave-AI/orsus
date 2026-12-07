/**
 * Real composition: the model looks at a workspace image through the agent loop, the image is logged and visible in the next
 * request, a path outside the workspace is refused without naming the Host, and the visual-check skill is published and withdrawn
 * with the plugin.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { LlmAdapter, ToolCallId, createUserMessage } from '@moonweaveai/cantilune-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { bootComposition } from './composition.ts'
import type { Composition } from './composition.ts'
import { createEnvironment, mountEnvironmentBinding, PNG_1X1, ScriptedProcesses, WORKSPACE } from './support.ts'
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
  it('uses the bound Agent workspace for file, PDF, and render-result targets by default', async () => {
    booted = await bootComposition(EnvironmentProcesses, [])
    const { context, workspace } = booted
    const agent = await context.agentLoop.create(SessionId('look-binding'), {}, { cwd: join(workspace, '..') })
    const remote = createEnvironment(({ argv }, fs) => { fs.put(`${argv.at(-1)}.png`, PNG_1X1); return {} })
    context.effect(() => () => remote.ctx.fiber.dispose(), 'look-test.remote')
    mountEnvironmentBinding(context, agent, WORKSPACE)
    const services = { fs: remote.fs, subprocess: remote.processes }
    context.provide('agentPresets', {
      serviceFor(candidate: Agent, name: keyof typeof services): Context[typeof name] | undefined {
        return candidate === agent ? services[name] : undefined
      },
    })
    remote.fs.put(`${WORKSPACE}/chart.png`, await solid(12, 6))
    remote.fs.put(`${WORKSPACE}/paper.pdf`, '%PDF-1.7')
    remote.fs.put(`${WORKSPACE}/.cantilune/render/saved.png`, await solid(16, 8))
    const scope = { agent, signal: new AbortController().signal }
    expect(await context.render.look({ target: 'chart.png' }, scope)).toMatchObject({ kind: 'file', fullWidth: 12 })
    expect(await context.render.look({ target: 'paper.pdf' }, scope)).toMatchObject({ kind: 'pdf-page', fullWidth: 1 })
    expect(await context.render.look({ target: 'render:saved' }, scope)).toMatchObject({ kind: 'render', fullWidth: 16 })
  })

  it('keeps the workspace root in realm mode when the working directory changes', async () => {
    booted = await bootComposition(EnvironmentProcesses, ['  config:', '    world: realm'])
    const { context, workspace } = booted
    const outside = join(workspace, '..', 'outside')
    const nested = join(workspace, 'nested')
    await mkdir(nested)
    await mkdir(outside)
    await writeFile(join(workspace, 'sibling.png'), await solid(12, 6))
    await writeFile(join(outside, 'private.png'), await solid(10, 5))
    const agent = await context.agentLoop.create(SessionId('look-fixed-root'), {}, { cwd: workspace })
    const scope = { agent, signal: new AbortController().signal }
    await context.workingDirectory.set(agent, nested)
    expect(await context.render.look({ target: join(workspace, 'sibling.png') }, scope)).toMatchObject({ fullWidth: 12 })
    await context.workingDirectory.set(agent, outside)
    await expect(context.render.look({ target: join(outside, 'private.png') }, scope))
      .rejects.toMatchObject({ code: 'LOOK_TARGET_OUTSIDE_WORKSPACE' })
  })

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
    const entry = [...booted.context.loader.entries()].find(candidate => candidate.options.name === 'cordis:@moonweaveai/cantilune-experimental-render')
    await entry?.fiber?.dispose()
    expect(await booted.context.skills.get(VISUAL_CHECK_SKILL)).toBeUndefined()
  })
})

describe('visualCheckSkill', () => {
  it('states the configured round limit and has no placeholder left', () => {
    const skill = visualCheckSkill({ maxRounds: 4 })
    expect(skill).toMatchObject({ name: VISUAL_CHECK_SKILL, source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } })
    expect(skill.content).toContain('Stop after 4 rounds of render, look, and fix')
    expect(skill.content).not.toContain('{{')
    expect(skill.content.startsWith('# Check your visual work')).toBe(true)
  })

  it('teaches the whole loop in the order render, look, list, zoom, fix, render again', () => {
    const { content } = visualCheckSkill({ maxRounds: 3 })
    const positions = ['**Render.**', '**Look.**', '**List defects against the request.**', '**Zoom where unsure.**', '**Fix.**', '**Render again**']
      .map(step => content.indexOf(step))
    expect(positions.every(position => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })
})
