/**
 * A resident and its descendant Sessions cannot read the credential store through any reader, using the real sandbox
 * policy, filesystem, file tools, search tools, shell executor, and web fetch provider over temporary directories.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/cantilune-agent-loop-testkit'
import AgentRegistry, { type Agent } from '@moonweaveai/cantilune-agent'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import LocalCredentialProvider from '@moonweaveai/cantilune-credentials-local'
import * as FsPolicy from '@moonweaveai/cantilune-fs-observation-policy'
import SandboxedFileSystem from '@moonweaveai/cantilune-fs-sandbox'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { LocalSandboxProvider } from '@moonweaveai/cantilune-sandbox-local'
import { seatbeltProfileArgs } from '../../../sandbox/sandbox-local/src/profiles.ts'
import SandboxPolicy, { setSandboxMode } from '@moonweaveai/cantilune-sandbox-policy'
import { SandboxBashExecutor } from '@moonweaveai/cantilune-bash-sandbox'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import LocalSubprocessRuntime from '@moonweaveai/cantilune-subprocess-local'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import * as ToolFs from '@moonweaveai/cantilune-tool-fs'
import * as ToolFsSearch from '@moonweaveai/cantilune-tool-fs-search'
import * as ToolStrReplaceEditor from '@moonweaveai/cantilune-tool-str-replace-editor'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { installResidentReadIsolation, residentReadDeny } from '../src/read-isolation.ts'
import { ResidentId } from '../src/types.ts'

const MARKER = 'fixture-credential-marker'
const RESIDENT_SESSION = SessionId('resident-session')

let base: string
let home: string
let work: string
let ctx: Context

beforeEach(async () => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-resident-isolation-')))
  home = join(base, 'user', '.cantilune')
  work = join(base, 'work')
  for (const dir of [join(home, 'skills'), join(home, 'sessions'), work]) mkdirSync(dir, { recursive: true })
  // Both the default home and DSH_HOME stay inside the fixture.
  vi.stubEnv('HOME', join(base, 'user'))
  vi.stubEnv('DSH_HOME', home)
  writeFileSync(join(home, 'credentials.json'), `{"note":"${MARKER}"}\n`, { mode: 0o600 })
  writeFileSync(join(home, 'sessions', 'log.jsonl'), `${MARKER}\n`)
  writeFileSync(join(home, 'skills', 'SKILL.md'), 'skill-body\n')
  writeFileSync(join(work, 'own.txt'), 'own-body\n')
  symlinkSync(join(home, 'credentials.json'), join(work, 'alias'))
  symlinkSync(join(home, 'credentials.json'), join(work, 'picture.png'))

  ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(LocalSandboxProvider, {})
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: work })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(SandboxedFileSystem, { cwd: work })
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.json'), watch: false })
  await ctx.plugin(FsPolicy)
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  // read_image checks the calling route's image input before it resolves the file.
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) } as never)
  await ctx.plugin(ToolFs)
  await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
  await ctx.plugin(ToolStrReplaceEditor, {})
  const installed = installResidentReadIsolation(ctx, {
    boundResidentId: id => id === RESIDENT_SESSION ? ResidentId('res-1') : undefined,
  })
  await vi.waitFor(() => { expect(installed()).toBe(true) })
})
afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

async function agent(id: SessionId, parentSession?: SessionId): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const session = Session.create(id, [], {
    version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: work, isSeeded: false,
    ...parentSession === undefined ? {} : { parentSession },
  })
  const value: Agent = {
    id, options: { provider: 'fixture', model: 'fixture' }, session, inbox: unsupportedInbox(), status: 'idle', ctx: scope.ctx,
    send: () => {}, followup: () => {}, steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {}, cancel() {}, runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

let calls = 0
async function call(owner: Agent, name: string, args: unknown): Promise<{ isError: boolean; text: string }> {
  const result = await ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId(`isolation-${++calls}`), name, arguments: args, agent: owner,
  })
  return { isError: result.isError, text: JSON.stringify(result.content) }
}

const view = (path: string) => ({
  command: 'view', path, file_text: null, insert_line: null, new_str: null, old_str: null, view_range: null,
})

function attacks(): [string, unknown][] {
  const store = join(home, 'credentials.json')
  return [
    ['read', { file_path: store }],
    ['read', { file_path: join(work, 'alias') }],
    ['read', { file_path: join(base, 'user', '.CANTILUNE', 'Credentials.json') }],
    ['read', { file_path: join(home, 'sessions', 'log.jsonl') }],
    ['read', { file_path: '../user/.cantilune/credentials.json' }],
    ['read_image', { file_path: join(work, 'picture.png') }],
    ['grep', { pattern: MARKER, path: store }],
    ['grep', { pattern: MARKER, path: home }],
    ['grep', { pattern: MARKER, path: join(work, 'alias') }],
    ['glob', { pattern: '**/*', path: home }],
    ['str_replace_editor', view(store)],
    ['str_replace_editor', view(home)],
    ['edit', { file_path: store, old_string: MARKER, new_string: 'x' }],
    ['write', { file_path: store, content: 'x' }],
  ]
}

describe('resident read isolation', () => {
  it('names only the Harness home when no credential provider or workspace is known', () => {
    const id = SessionId('bare')
    const session = Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false })
    const request = residentReadDeny(new Context(), session)
    expect(request.roots).toContain(home)
    expect(request.files).toEqual([])
    expect(request.replaced).toEqual([])
    expect(request.allow.every(path => request.roots.some(root => path.startsWith(root)))).toBe(true)
  })


  it.each([['the resident Session', false], ['a descendant Session', true]])(
    'refuses the credential store through every file reader for %s', async (_name, descendant) => {
      const resident = await agent(RESIDENT_SESSION)
      const owner = descendant ? await agent(SessionId('child'), RESIDENT_SESSION) : resident
      for (const [tool, args] of attacks()) {
        const result = await call(owner, tool, args)
        const label = `${tool} ${JSON.stringify(args)}`
        expect(result.isError, label).toBe(true)
        // A refusal echoes the requested pattern for grep, so only a matched line would show the stored JSON.
        expect(result.text, label).not.toContain('note')
        expect(result.text, label).toMatch(/Harness secret or state files/)
      }
      expect(readFileSync(join(home, 'credentials.json'), 'utf8')).toContain(MARKER)
    })

  it('omits a symlink to the store from searches of the workspace', async () => {
    const owner = await agent(RESIDENT_SESSION)
    for (const result of [await call(owner, 'grep', { pattern: MARKER, path: work }),
      await call(owner, 'glob', { pattern: '**/*', path: work })]) {
      expect(result.text).not.toContain('note')
      expect(result.text).not.toContain('alias')
      expect(result.text).not.toContain('picture')
    }
  })

  it('keeps the workspace and skills readable and protects Host secrets from ordinary Sessions too', async () => {
    const resident = await agent(RESIDENT_SESSION)
    expect((await call(resident, 'read', { file_path: join(work, 'own.txt') })).text).toContain('own-body')
    expect((await call(resident, 'read', { file_path: join(home, 'skills', 'SKILL.md') })).text).toContain('skill-body')
    expect((await call(resident, 'grep', { pattern: 'own-body', path: work })).text).toContain('own.txt')
    const human = await agent(SessionId('human-session'))
    for (const [tool, args] of attacks()) {
      const result = await call(human, tool, args)
      expect(result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true)
      expect(result.text).not.toContain('note')
    }
  })

  it('keeps attachment files readable for ordinary Sessions only', async () => {
    const stored = join(home, 'attachments', 'v1', 'file.txt')
    const normalized = join(home, 'cache', 'attachments', 'copy.txt')
    for (const path of [stored, normalized]) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'attached-body\n')
    }
    const human = await agent(SessionId('human-session'))
    const resident = await agent(RESIDENT_SESSION)
    for (const path of [stored, normalized]) {
      expect((await call(human, 'read', { file_path: path })).text).toContain('attached-body')
      expect((await call(resident, 'read', { file_path: path })).isError).toBe(true)
    }
  })

  it.each([['the resident Session', false], ['a descendant Session', true]])(
    'never gives %s the fallback that runs without protection', async (_name, descendant) => {
      const resident = await agent(RESIDENT_SESSION)
      const owner = descendant ? await agent(SessionId('child'), RESIDENT_SESSION) : resident
      expect(ctx.sandboxPolicy.protectionOf(owner.session)).toBeUndefined()
      for (const mode of ['read-only', 'workspace-write', 'danger-full-access'] as const) {
        const policy = ctx.sandboxPolicy.resolve({ session: owner.session, mode })
        expect(policy.readDeny).toBeDefined()
        expect(policy.hostSecretProtection).toBeUndefined()
        expect(ctx.sandboxPolicy.shellProtectionOf(policy)).toBeUndefined()
      }
    })

  it('runs an ordinary full-access command and reports the protection as absent', async () => {
    const human = await agent(SessionId('human-session'))
    await ctx.plugin(SandboxBashExecutor, { cwd: work, timeoutMs: 30_000 })
    const policy = ctx.sandboxPolicy.resolve({ session: human.session, mode: 'danger-full-access' })
    expect(policy.readDeny).toBeUndefined()
    expect(ctx.sandboxPolicy.shellProtectionOf(policy)).toBe('absent')
    const result = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'cat own.txt', sandboxPolicy: policy }))).result()
    expect(result.exitCode).toBe(0)
  })

  it('allows full-access bash commands to execute cleanly instead of failing with SandboxReadDenyUnenforceableError', async () => {
    const owner = await agent(RESIDENT_SESSION)
    await ctx.plugin(SandboxBashExecutor, { cwd: work, timeoutMs: 30_000 })
    const explicitPolicy = ctx.sandboxPolicy.resolve({ session: owner.session, mode: 'danger-full-access' })
    const explicitResult = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'true', sandboxPolicy: explicitPolicy }))).result()
    expect(explicitResult.exitCode).toBe(0)

    setSandboxMode(owner.session, 'danger-full-access')
    const overridePolicy = ctx.sandboxPolicy.resolve({ session: owner.session })
    expect(overridePolicy.readDeny).toBeUndefined()
    const overrideResult = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'cat own.txt', sandboxPolicy: overridePolicy }))).result()
    expect(overrideResult.exitCode).toBe(0)
  })

  const seatbeltUsable = process.platform === 'darwin' && spawnSync('sandbox-exec',
    [...seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], { timeout: 5_000 }).status === 0

  it.skipIf(!seatbeltUsable)('refuses the credential store to the real sandboxed shell of an ordinary Session', async () => {
    const human = await agent(SessionId('human-session'))
    await ctx.plugin(SandboxBashExecutor, { cwd: work, timeoutMs: 30_000 })
    const run = async (command: string) => (await ctx.shell.execute(ctx.shell.resolve({
      command, sandboxPolicy: ctx.sandboxPolicy.resolve({ session: human.session }),
    }))).result()
    const refused = await run(`cat '${join(home, 'credentials.json')}'`)
    expect(refused.exitCode).not.toBe(0)
    expect(JSON.stringify(refused)).not.toContain(MARKER)
    expect((await run('cat own.txt && echo made > made.txt')).exitCode).toBe(0)
  })

  it.skipIf(!seatbeltUsable)('refuses the credential store to the real sandboxed shell', async () => {
    const owner = await agent(RESIDENT_SESSION)
    await ctx.plugin(SandboxBashExecutor, { cwd: work, timeoutMs: 30_000 })
    const run = async (command: string) => (await ctx.shell.execute(ctx.shell.resolve({
      command, sandboxPolicy: ctx.sandboxPolicy.resolve({ session: owner.session }),
    }))).result()
    for (const command of [`cat '${join(home, 'credentials.json')}'`, 'cat alias', `grep -r note '${home}'`]) {
      const result = await run(command)
      expect(result.exitCode, command).not.toBe(0)
      expect(JSON.stringify(result), command).not.toContain(MARKER)
    }
    const allowed = await run(`cat own.txt '${join(home, 'skills', 'SKILL.md')}'`)
    expect(allowed.exitCode).toBe(0)
  })

  it('refuses Host process state to every in-process reader and to searches', async () => {
    const owner = await agent(RESIDENT_SESSION)
    symlinkSync('/proc/self/environ', join(work, 'environ'))
    for (const [tool, args] of [
      ['grep', { pattern: '.', path: '/proc/self/environ' }],
      ['grep', { pattern: '.', path: '/proc' }],
      ['grep', { pattern: '.', path: join(work, 'environ') }],
      ['glob', { pattern: '*', path: '/proc/self' }],
      ['read', { file_path: '/proc/self/environ' }],
      ['read', { file_path: join(work, 'environ') }],
      ['read', { file_path: '/dev/fd/0' }],
      ['str_replace_editor', view('/proc/self/environ')],
    ] as const) {
      const result = await call(owner, tool, args)
      expect(result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true)
      expect(result.text).toMatch(/Harness secret or state files/)
    }
  })

  it('refuses the temporary sibling of the credential store', async () => {
    const temporary = join(home, 'credentials.json.0a1b2c3d4e5f.tmp')
    writeFileSync(temporary, MARKER)
    const owner = await agent(RESIDENT_SESSION)
    expect(ctx.sandboxPolicy.readDenyOf(owner.session)?.replaced).toEqual([join(home, 'credentials.json')])
    expect((await call(owner, 'read', { file_path: temporary })).text).not.toContain(MARKER)
  })

  it('cannot fetch a file or loopback URL that would reach local secrets', async () => {
    const provider = new HttpFetchProvider({
      maxResponseBytes: 1000, maxBodyChars: 1000, timeoutMs: 1000, maxRedirects: 0, userAgent: 'test',
    })
    for (const url of [`file://${join(home, 'credentials.json')}`, 'http://127.0.0.1:9/', 'http://localhost:9/', 'http://[::1]:9/']) {
      await expect(provider.fetch({ url }, new AbortController().signal), url).rejects.toThrow()
    }
  })
})
