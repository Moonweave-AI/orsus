/**
 * Real composition: a test-only `cordis.yml` boots the Loader with the render plugin in `world: realm`, an agent loop, a real
 * filesystem rooted in a temporary workspace, and a test-owned process seam standing in for the environment's. The model calls
 * `render`; the spec asserts what the model sees, what is durable, and what lands in the workspace.
 */

import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { LlmAdapter, ToolCallId, createUserMessage } from '@moonweaveai/cantilune-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import * as Render from '../src/index.ts'
import { bootComposition } from './composition.ts'
import type { Composition } from './composition.ts'
import { PNG_1X1, ScriptedProcesses } from './support.ts'
import type { ScriptedRun } from './support.ts'

const GOOD = '{"kind":"graphviz","source":"digraph { a -> b }","options":{"name":"flow"}}'
const BAD = '{"kind":"graphviz","source":"digraph {\\n  a -> b\\n  }}\\n","options":{"name":"bad"}}'
const SVG = '{"kind":"graphviz","source":"digraph {}","options":{"name":"vector","format":"svg"}}'

/** The environment's renderer: writes a PNG for a valid graph and prints Graphviz's own syntax error for the bad one. */
function environmentRenderer(spec: SubprocessSpawnSpec): ScriptedRun {
  const input = spec.argv.at(-1) ?? ''
  if (input.endsWith('bad.dot')) return { exitCode: 1, stderr: `Error: ${input}: syntax error in line 3 near '}'\n` }
  if (spec.argv[0] === 'pdftoppm') {
    writeFileSync(`${spec.argv.at(-1)}.png`, PNG_1X1)
    return {}
  }
  const output = spec.argv[spec.argv.indexOf('-o') + 1] ?? ''
  writeFileSync(output, output.endsWith('.svg') ? '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="4" height="4"/></svg>' : PNG_1X1)
  return {}
}

class EnvironmentProcesses extends ScriptedProcesses<undefined> {
  constructor(ctx: Context) {
    super(ctx, undefined, environmentRenderer)
  }
}

class RenderModel extends LlmAdapter {
  requests: GenerateOptions[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const calls = [GOOD, BAD, SVG]
    const call = calls[this.requests.length - 1]
    if (call !== undefined) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(`render-${this.requests.length}`), name: 'render', arguments: call } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fixed the graph.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

let booted: Composition | undefined
afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function boot(renderConfig: string[]): Promise<Composition> {
  booted = await bootComposition(EnvironmentProcesses, renderConfig)
  return booted
}

describe('render through the real Loader', () => {
  it('renders in the environment, returns the image, and reports a located syntax error the model can fix', async () => {
    const environment = await boot(['  config:', '    world: realm'])
    const model = new RenderModel()
    environment.context.llm.registerAdapter(['fixture'], model)
    const agent = await environment.context.agentLoop.create(SessionId('render-loader'), { provider: 'fixture', model: 'vision' }, { cwd: environment.workspace })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Draw a -> b, then fix the broken graph.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(model.requests).toHaveLength(4)

    const schema = environment.context.tools.schemas().find(tool => tool.name === 'render')
    expect(schema?.description).toContain('RENDER_SYNTAX_ERROR')
    expect(JSON.stringify(schema?.parameters)).toContain('"graphviz"')

    const events = agent.session.snapshotEvents()
    const good = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'render-1')
    if (good?.type !== 'tool/result') throw new Error('missing render result')
    const image = good.data.message.content.find(block => block.type === 'image')
    if (image?.type !== 'image') throw new Error('missing image block')
    expect((await environment.context.attachments.readImage(image.attachment)).ref.mediaType).toBe('image/png')
    const text = good.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    expect(text).toContain('graphviz -> .cantilune/render/flow.png (png, 1x1 px')
    expect(text).toContain('Source: .cantilune/render/flow.dot')
    expect(await readFile(join(environment.workspace, '.cantilune/render/flow.dot'), 'utf8')).toBe('digraph { a -> b }')
    expect((await readFile(join(environment.workspace, '.cantilune/render/flow.png'))).byteLength).toBe(PNG_1X1.byteLength)

    const bad = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'render-2')
    if (bad?.type !== 'tool/result') throw new Error('missing failed render result')
    expect(bad.data.message.isError).toBe(true)
    const failure = JSON.stringify(bad.data.message.content)
    expect(failure).toContain('RENDER_SYNTAX_ERROR in graphviz source at line 3, column 3')
    expect(failure).toContain('Fix the source and call render again.')
    expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain('RENDER_SYNTAX_ERROR')
    expect(JSON.stringify([good.data.message.content, bad.data.message.content])).not.toContain(environment.workspace)
    expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(JSON.stringify(image.attachment))

    const vector = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'render-3')
    if (vector?.type !== 'tool/result') throw new Error('missing SVG result')
    const file = vector.data.message.content.find(block => block.type === 'file')
    if (file?.type !== 'file') throw new Error('missing persisted SVG file reference')
    const parts: Buffer[] = []
    for await (const part of environment.context.attachments.readFileStream(file.attachment)) parts.push(Buffer.from(part))
    expect(Buffer.concat(parts).toString('utf8')).toMatch(/<rect\b/u)
    expect(Buffer.concat(parts).toString('utf8')).not.toContain('<script')
  })

  it('passes every option through the tool and reports files, pages, and sanitization', async () => {
    const environment = await boot(['  config:', '    world: realm'])
    const agent = await environment.context.agentLoop.create(SessionId('render-options'), {}, { cwd: environment.workspace })
    const call = (id: string, args: object) => environment.context.tools.execute({
      name: 'render', callId: ToolCallId(id), arguments: args, agent, signal: new AbortController().signal,
    })
    const text = (blocks: readonly { type: string }[]): string => JSON.stringify(blocks)

    const mermaid = await call('mermaid', {
      kind: 'mermaid',
      source: 'graph TD; a-->b',
      options: { format: 'png', width: 640, height: 480, scale: 2, background: 'transparent', name: 'm' },
    })
    expect(text(mermaid.content)).not.toContain('RENDER_')
    expect(text(mermaid.content)).toContain('mermaid -> .cantilune/render/m.png')

    const svg = await call('svg', { kind: 'graphviz', source: 'digraph {}', options: { format: 'svg', name: 's' } })
    expect(text(svg.content)).toContain('Sanitized: removed 1 elements')
    expect(text(svg.content)).toContain('s.svg (svg')
    const file = svg.content.find(block => block.type === 'file')
    if (file?.type !== 'file') throw new Error('missing sanitized SVG attachment')
    expect(svg.meta).toMatchObject({ outputs: [{ attachment: file.attachment }] })
    const chunks: Buffer[] = []
    for await (const chunk of environment.context.attachments.readFileStream(file.attachment)) chunks.push(Buffer.from(chunk))
    expect(Buffer.concat(chunks).toString('utf8')).toContain('<rect')
    expect(Buffer.concat(chunks).toString('utf8')).not.toContain('<script')

    await writeFile(join(environment.workspace, 'paper.pdf'), '%PDF-1.7')
    const pdf = await call('pdf', { kind: 'pdf-page', source: 'paper.pdf', options: { pages: [2, 3], dpi: 100, name: 'p' } })
    expect(text(pdf.content)).toContain('pdf-page page 2 -> .cantilune/render/p-p2.png')
    expect(text(pdf.content)).toContain('page 3')
  })

  it('rasterizes a PDF as the first render in a fresh workspace', async () => {
    const { context, workspace } = await boot(['  config:', '    world: realm'])
    const agent = await context.agentLoop.create(SessionId('render-first-pdf'), {}, { cwd: workspace })
    await writeFile(join(workspace, 'paper.pdf'), '%PDF-1.7')
    const rendered = await context.render.render({ kind: 'pdf-page', source: 'paper.pdf', options: { name: 'paper' } }, { agent, signal: new AbortController().signal })
    expect(rendered.outputs[0]?.path).toBe('.cantilune/render/paper-p1.png')
    expect(await readFile(join(workspace, '.cantilune/render/paper-p1.png'))).toEqual(PNG_1X1)
  })

  it('refuses a PDF outside the workspace, a symlinked output directory, and a symlinked output file', async () => {
    const { context, workspace } = await boot(['  config:', '    world: realm'])
    const agent = await context.agentLoop.create(SessionId('render-confined'), {}, { cwd: workspace })
    const scope = { agent, signal: new AbortController().signal }
    const outside = join(workspace, '..', 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'paper.pdf'), '%PDF-1.7')
    await expect(context.render.render({ kind: 'pdf-page', source: '../outside/paper.pdf' }, scope))
      .rejects.toMatchObject({ code: 'RENDER_INPUT_INVALID', message: expect.stringContaining('only within the Session workspace') as string })
    await symlink(outside, join(workspace, 'redirect'), 'junction')
    const renderer = new Render.RenderServiceImpl(context, Render.resolveSettings({ outputDir: 'redirect' }))
    renderer.registerWorld(Render.realmWorldProvider(context))
    const graph = { kind: 'graphviz', source: 'digraph {}', options: { name: 'escape' } } as const
    try {
      await expect(renderer.render(graph, scope)).rejects.toMatchObject({ code: 'RENDER_INPUT_INVALID' })
      await expect(readFile(join(outside, 'escape.dot'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await renderer.dispose()
    }
    const outputDir = join(workspace, '.cantilune/render')
    await mkdir(outputDir, { recursive: true })
    await writeFile(join(outside, 'existing.png'), 'unchanged')
    await symlink(join(outside, 'existing.png'), join(outputDir, 'escape.png'), 'file')
    await expect(context.render.render(graph, scope)).rejects.toMatchObject({ code: 'RENDER_INPUT_INVALID' })
    expect(await readFile(join(outside, 'existing.png'), 'utf8')).toBe('unchanged')
  })

  it('refuses a dangling output symlink before creating the outside file', async () => {
    const { context, workspace } = await boot(['  config:', '    world: realm'])
    const agent = await context.agentLoop.create(SessionId('render-dangling-output'), {}, { cwd: workspace })
    const outside = join(workspace, '..', 'missing.png')
    const outputDir = join(workspace, '.cantilune/render')
    await mkdir(outputDir, { recursive: true })
    await symlink(outside, join(outputDir, 'escape.png'), 'file')

    const graph = { kind: 'graphviz', source: 'digraph {}', options: { name: 'escape' } } as const
    const result = await context.render.render(graph, { agent, signal: new AbortController().signal })
      .then(() => undefined, (error: unknown) => error)
    await expect(readFile(outside)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(result).toMatchObject({ code: 'RENDER_INPUT_INVALID' })
  })

  it('refuses a dangling ancestor of the output directory before writing the source', async () => {
    const { context, workspace } = await boot(['  config:', '    world: realm', '    outputDir: redirect/nested'])
    const agent = await context.agentLoop.create(SessionId('render-dangling-directory'), {}, { cwd: workspace })
    await symlink(join(workspace, '..', 'missing'), join(workspace, 'redirect'), 'junction')
    const write = vi.spyOn(context.fs, 'writeText')
    await expect(context.render.render({ kind: 'graphviz', source: 'digraph {}' }, { agent, signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'RENDER_INPUT_INVALID' })
    expect(write).not.toHaveBeenCalled()
  })

  it('answers with the realm seams, and without a workspace when no agent is given', async () => {
    const environment = await boot(['  config:', '    world: realm'])
    const provider = Render.realmWorldProvider(environment.context)
    const world = await provider.world({ signal: new AbortController().signal })
    expect(world?.fs).toBeDefined()
    expect(world?.workspace).toBeUndefined()
    expect(await Render.realmWorldProvider(new Context()).world({ signal: new AbortController().signal })).toBeUndefined()
  })

  it('refuses to render on the Host when no environment world is bound', async () => {
    const environment = await boot([])
    const agent = await environment.context.agentLoop.create(SessionId('render-unbound'), {}, { cwd: environment.workspace })
    const result = await environment.context.tools.execute({
      name: 'render', callId: ToolCallId('unbound'), arguments: JSON.parse(GOOD) as object, agent, signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('never on the Host')
  })

  it('withdraws the service and the tool when its fiber is disposed', async () => {
    const environment = await boot(['  config:', '    world: realm'])
    expect(environment.context.get('render')).toBeDefined()
    expect(environment.context.tools.get('render')).toBeDefined()
    const entry = [...environment.context.loader.entries()].find(candidate => candidate.options.name === 'cordis:@moonweaveai/cantilune-experimental-render')
    await entry?.fiber?.dispose()
    expect(environment.context.get('render')).toBeUndefined()
    expect(environment.context.tools.schemas().some(tool => tool.name === 'render')).toBe(false)
  })

  it('fails loud at load for an invalid configuration, before anything registers', () => {
    const ctx = new Context()
    expect(() => { Render.apply(ctx, { outputDir: '../escape' }) }).toThrow(/outputDir/u)
    expect(ctx.get('render')).toBeUndefined()
  })
})
