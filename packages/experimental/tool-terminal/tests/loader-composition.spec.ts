import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/cantilune-agent-loop-testkit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import AgentRegistry from '@moonweaveai/cantilune-agent'
import type { Agent } from '@moonweaveai/cantilune-agent'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import TerminalSessionService from '@moonweaveai/cantilune-terminal'
import SandboxProvider from '@moonweaveai/cantilune-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@moonweaveai/cantilune-sandbox'
import SandboxPolicyService from '@moonweaveai/cantilune-sandbox-policy'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import LocalSubprocessRuntime from '@moonweaveai/cantilune-subprocess-local'
import * as TerminalLocal from '@moonweaveai/cantilune-terminal-bash'
import * as ToolPty from '@moonweaveai/cantilune-tool-terminal'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

class PassthroughSandbox extends SandboxProvider {
  async confine(argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

async function agent(ctx: Context): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = SessionId('pty-loader-agent')
  const session = Session.create(id)
  const value: Agent = {
    id, options: {}, session, inbox: unsupportedInbox(),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const suite = process.platform === 'linux' || process.platform === 'darwin' ? describe : describe.skip

suite('terminal real Loader composition through cordis.yml', () => {
  it('boots cordis.yml and preserves shell state across real tool calls', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-pty-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@moonweaveai/cantilune-agent'",
      "- name: '@moonweaveai/cantilune-system-prompt'",
      "- name: '@moonweaveai/cantilune-tools'",
      "- name: '@moonweaveai/cantilune-terminal'",
      "- name: '@moonweaveai/cantilune-test-sandbox'",
      "- name: '@moonweaveai/cantilune-session-projection'",
      "- name: '@moonweaveai/cantilune-sandbox-policy'",
      '  config:',
      '    mode: danger-full-access',
      `    workspaceRoot: ${JSON.stringify(root)}`,
      "- name: '@moonweaveai/cantilune-subprocess-local'",
      "- name: '@moonweaveai/cantilune-terminal-bash'",
      '  config:',
      '    pollIntervalMs: 10',
      '    exactProbeAfterMs: 20',
      '    idleSilenceMs: 250',
      '    handoffGraceMs: 250',
      '    timeoutMs: 2000',
      '    disposeGraceMs: 500',
      "- name: '@moonweaveai/cantilune-tool-terminal'",
      '',
    ].join('\n'))

    context = new Context()

    provideWorkingDirectoryFixture(context)
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@moonweaveai/cantilune-agent', AgentRegistry],
      ['@moonweaveai/cantilune-system-prompt', SystemPrompt],
      ['@moonweaveai/cantilune-tools', ToolRuntime],
      ['@moonweaveai/cantilune-terminal', TerminalSessionService],
      ['@moonweaveai/cantilune-test-sandbox', PassthroughSandbox],
      ['@moonweaveai/cantilune-session-projection', SessionProjectionRegistry],
      ['@moonweaveai/cantilune-sandbox-policy', SandboxPolicyService],
      ['@moonweaveai/cantilune-subprocess-local', LocalSubprocessRuntime],
      ['@moonweaveai/cantilune-terminal-bash', TerminalLocal],
      ['@moonweaveai/cantilune-tool-terminal', ToolPty],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const owner = await agent(context)
    const signal = new AbortController().signal
    const spawn = await context.tools.execute({
      signal, callId: ToolCallId('spawn'), name: 'terminal_open', arguments: { type: 'shell', name: 'main', cwd: root }, agent: owner,
    })
    expect(resultText(spawn)).toContain('started terminal session pty-1 (main)')

    await context.tools.execute({
      signal, callId: ToolCallId('state'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'export KEEP=loader; cd /' }, agent: owner,
    })
    const read = await context.tools.execute({
      signal, callId: ToolCallId('read'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"' }, agent: owner,
    })
    expect(resultText(read)).toContain('cwd=/ keep=loader')
    expect(context.terminals.list(owner)).toHaveLength(1)
  }, 15_000)
})
