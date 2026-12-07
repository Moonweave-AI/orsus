/** Explicit deliveries commit only after a successful final tool result. */
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/cantilune-agent-loop-testkit'
import { mkdtemp, rm, writeFile, symlink, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AgentRegistry, { type Agent } from '@moonweaveai/cantilune-agent'
import LocalFileSystem from '@moonweaveai/cantilune-fs-local'
import { createScope, type Scope } from '@moonweaveai/cantilune-scope'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import { turnBoundaryProjectionDefinition } from '@moonweaveai/cantilune-agent-loop'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { defineTool } from '@moonweaveai/cantilune-tools'
import type { PresentedFile } from '../src/types.ts'
import * as Present from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
let callNumber = 0
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})
async function agent(ctx: Context, cwd: string | undefined): Promise<Agent> {
  const id = SessionId(`present-owner-${++callNumber}`)
  let scope: Scope
  const session = Session.create(id, [], {
    version: SESSION_FORMAT_VERSION, id, createdAt: 0, ...cwd === undefined ? {} : { cwd }, isSeeded: false,
  })
  const value: Agent = {
    id,
    options: {},
    session,
    inbox: unsupportedInbox(),
    status: 'idle',
    get ctx() { return scope.ctx },
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, value) }, { inject: ['tools'] }))
  await ctx.agents.register(value)
  return value
}


async function setup(maxClaims?: number) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-present-minimal-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(SessionProjectionRegistry)
  ctx.sessionProjections.register(turnBoundaryProjectionDefinition)
  const fiber = ctx.plugin(Present, { maxFiles: 2, maxClaims: maxClaims ?? 20 })
  await fiber
  const owner = await agent(ctx, root)
  owner.session.append('turn/start', { turn: 1 })
  const execute = (files: unknown, claims?: string[]) => ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId(`call-${++callNumber}`),
    name: 'present', arguments: { files, ...claims === undefined ? {} : { claims } }, agent: owner,
  })
  return { ctx, owner, root, fiber, execute }
}

describe('present', () => {
  it('declares binary files without reading or copying contents, and records one delivery', async () => {
    const { ctx, owner, root, execute, fiber } = await setup()
    const data = Uint8Array.of(80, 75, 0, 255)
    await writeFile(join(root, '报告.docx'), data)
    const read = vi.spyOn(ctx.fs, 'readBytes')
    const result = await execute([{ path: '报告.docx', description: 'Report' }])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('present failed')
    const files = (result.value as unknown as { files: PresentedFile[] }).files
    expect(files).toHaveLength(1)
    expect(owner.session.snapshotEvents().find(event => event.type === 'deliverables/presented')?.data.files).toEqual(files)
    expect(files).toEqual([{ path: await realpath(join(root, '报告.docx')), description: 'Report' }])
    expect(read).not.toHaveBeenCalled()
    expect(ctx.get('attachments')).toBeUndefined()
    await fiber.dispose()
    expect(ctx.tools.get('present', owner)).toBeUndefined()
  })

  it('ignores a different present definition in the calling agent scope', async () => {
    const { owner, execute } = await setup()
    owner.ctx.tools.register(defineTool({
      name: 'present', description: 'Scoped replacement.', parameters: {},
      output: {
        schema: {
          type: 'object', additionalProperties: false,
          properties: {
            turn: { type: 'integer', required: true },
            files: { type: 'array', required: true, items: { type: 'string' } },
          },
        },
        render: () => [],
      },
      execute: async () => ({ turn: 1, files: [] }),
    }))
    expect((await execute([])).isError).toBe(false)
    expect(owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toEqual([])
  })

  it('records once when ancestor and agent scopes both mount present', async () => {
    const { owner, root, execute } = await setup()
    await owner.ctx.plugin(Present, { maxFiles: 2, maxClaims: 20 })
    await writeFile(join(root, 'a'), 'a')
    expect((await execute([{ path: 'a' }])).isError).toBe(false)
    const deliveries = owner.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]?.data.files[0]?.path).toBe(await realpath(join(root, 'a')))
  })

  it('does not publish deliveries after post-execute blocks a successful declaration', async () => {
    const { ctx, root, owner, execute } = await setup()
    await writeFile(join(root, 'a'), 'a')
    ctx.on('tools/post-execute', async (_exec, _result, next) => {
      await next()
      return { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] }
    })
    expect((await execute([{ path: 'a' }])).isError).toBe(true)
    expect(owner.session.snapshotEvents().some(event => event.type === 'deliverables/presented')).toBe(false)
  })

  it('rejects missing, non-file, empty, and excessive inputs', async () => {
    const { root, owner, execute } = await setup()
    await writeFile(join(root, 'large'), 'four')
    await symlink(tmpdir(), join(root, 'outside'))
    for (const files of [[], [{ path: '' }], [{ path: 'missing' }], [{ path: '.' }], [{ path: 'outside' }], [{ path: 'large' }, { path: 'large' }, { path: 'large' }]]) {
      const result = await execute(files)
      expect(result.isError, JSON.stringify(files)).toBe(true)
    }
    expect(owner.session.snapshotEvents().some(event => event.type === 'deliverables/presented')).toBe(false)
  })


})


describe('present claims', () => {
  const described = [
    { id: 'claim-1', text: 'Revenue grew.', status: 'supported', sources: [
      { kind: 'file', locator: 'report.txt', relation: 'supports', page: 2, section: 'Results', figure: 'F1' },
      { kind: 'url', locator: 'https://example.test/a', relation: 'contradicts' },
    ] },
  ]

  it('shows the described claims with the delivery and renders their sources', async () => {
    const { ctx, root, execute, owner } = await setup()
    await writeFile(join(root, 'a.txt'), 'x')
    const describe = vi.fn(() => described)
    ctx.provide('claimReports', { describe })
    const result = await execute([{ path: 'a.txt' }], ['claim-1'])
    if (result.isError) throw new Error('present failed')
    expect(describe).toHaveBeenCalledWith(['claim-1'])
    expect(result.value).toEqual(expect.objectContaining({ claims: described }))
    const rendered = ctx.tools.get('present', owner)?.output?.render?.({ files: [{ path: 'a.txt' }] }, { turn: 1, files: [{ path: 'a.txt' }], claims: described })
    expect(JSON.stringify(rendered)).toContain('Claim claim-1 [supported]: Revenue grew.')
    expect(JSON.stringify(rendered)).toContain('supports file report.txt (page 2, section Results, figure F1)')
    expect(JSON.stringify(rendered)).toContain('contradicts url https://example.test/a')
  })

  it('omits claims when none are requested', async () => {
    const { root, execute } = await setup()
    await writeFile(join(root, 'a.txt'), 'x')
    const result = await execute([{ path: 'a.txt' }])
    if (result.isError) throw new Error('present failed')
    expect(result.value).not.toHaveProperty('claims')
  })

  it('fails when claims are requested without a mounted ledger', async () => {
    const { root, execute } = await setup()
    await writeFile(join(root, 'a.txt'), 'x')
    const result = await execute([{ path: 'a.txt' }], ['claim-1'])
    expect(result.isError).toBe(true)
  })

  it('rejects more claims than maxClaims', async () => {
    const { ctx, root, execute } = await setup(1)
    await writeFile(join(root, 'a.txt'), 'x')
    ctx.provide('claimReports', { describe: () => described })
    const result = await execute([{ path: 'a.txt' }], ['claim-1', 'claim-2'])
    expect(result.isError).toBe(true)
  })

  it('validates maxClaims before registering the tool', () => {
    for (const config of [{ maxClaims: 0 }, { maxClaims: 1.5 }]) {
      expect(() => { Present.apply(new Context(), { maxFiles: 1, ...config }) }).toThrow('positive integer maxClaims')
    }
  })
})

it('validates deployment limits before registering the tool', () => {
  for (const config of [{ maxFiles: 0 }, { maxFiles: 1.5 }, { maxFiles: Number.POSITIVE_INFINITY }]) {
    expect(() => { Present.apply(new Context(), { maxClaims: 1, ...config }) }).toThrow('positive integer maxFiles')
  }
})

it('requires an agent, an open turn, and a workspace', async () => {
  const { ctx, owner, execute } = await setup()
  const detached = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('detached'), name: 'present', arguments: { files: [{ path: 'a' }] } })
  expect(detached.isError).toBe(true)
  owner.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect((await execute([{ path: 'a' }])).isError).toBe(true)
  const noWorkspace = await agent(ctx, undefined)
  noWorkspace.session.append('turn/start', { turn: 1 })
  const absent = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('no-workspace'), name: 'present', arguments: { files: [{ path: 'a' }] }, agent: noWorkspace })
  expect(absent.isError).toBe(true)
})


it('declares readable files outside the Session directory using absolute and relative paths', async () => {
  const { root, execute, owner } = await setup()
  const outside = await mkdtemp(join(tmpdir(), 'dsh-present-external-'))
  cleanups.push(() => rm(outside, { recursive: true, force: true }))
  const file = join(outside, 'report.txt')
  await writeFile(file, 'external report')
  const files = [{ path: file }, { path: relative(root, file) }]
  expect((await execute(files)).isError).toBe(false)
  expect(owner.session.snapshotEvents().find(event => event.type === 'deliverables/presented')?.data.files).toEqual([{ path: await realpath(file) }, { path: await realpath(file) }])
})

it('refuses a final symlink to an ordinary file', async () => {
  const { root, execute } = await setup()
  await writeFile(join(root, 'source'), 'source')
  await symlink(join(root, 'source'), join(root, 'link'))
  expect((await execute([{ path: 'link' }])).isError).toBe(true)
})


it('refuses a file replaced by a directory after inspecting its final component', async () => {
  const { ctx, root, execute } = await setup()
  await writeFile(join(root, 'source'), 'source')
  const directory = await ctx.fs.stat(await ctx.fs.resolve(root))
  vi.spyOn(ctx.fs, 'stat').mockResolvedValueOnce(directory)
  expect((await execute([{ path: 'source' }])).isError).toBe(true)
})
