import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import AgentRegistry from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import LocalFileSystem from '@moonweaveai/dsh-fs-local'
import LlmRuntime, { ToolCallId } from '@moonweaveai/dsh-llm'
import LocalSandbox from '@moonweaveai/dsh-sandbox-local'
import SandboxPolicyService from '@moonweaveai/dsh-sandbox-policy'
import SessionStore, { SessionId } from '@moonweaveai/dsh-session'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import LocalSubprocessRuntime from '@moonweaveai/dsh-subprocess-local'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
import WorkingDirectoryService from '@moonweaveai/dsh-working-directory'
import WorktreeService from '@moonweaveai/dsh-experimental-worktree'
import * as ToolWorktree from '../src/index.ts'

const exec = promisify(execFile)
let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('worktree tool through real Loader composition', () => {
  it('creates and enters a new checkout, reports canonical fields, and unregisters on disposal', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-worktree-loader-')))
    const repository = join(root, 'repo')
    await mkdir(repository)
    const git = (...args: string[]) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: repository,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
    })
    await git('init', '-b', 'main')
    await git('config', 'core.autocrlf', 'false')
    await writeFile(join(repository, 'file.txt'), 'committed\n')
    await git('add', 'file.txt')
    await git('-c', 'user.name=Worktree fixture', '-c', 'user.email=worktree@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'initial')
    const baseCommit = (await git('rev-parse', 'HEAD')).stdout.trim()

    const modules = new Map<string, unknown>([
      ['@moonweaveai/dsh-agent', AgentRegistry],
      ['@moonweaveai/dsh-session', SessionStore],
      ['@moonweaveai/dsh-session-projection', SessionProjectionRegistry],
      ['@moonweaveai/dsh-system-prompt', SystemPrompt],
      ['@moonweaveai/dsh-llm', LlmRuntime],
      ['@moonweaveai/dsh-tools', ToolRuntime],
      ['@moonweaveai/dsh-fs-local', LocalFileSystem],
      ['@moonweaveai/dsh-subprocess-local', LocalSubprocessRuntime],
      ['@moonweaveai/dsh-sandbox-local', LocalSandbox],
      ['@moonweaveai/dsh-sandbox-policy', SandboxPolicyService],
      ['@moonweaveai/dsh-working-directory', WorkingDirectoryService],
      ['@moonweaveai/dsh-experimental-worktree', WorktreeService],
      ['@moonweaveai/dsh-experimental-tool-worktree', ToolWorktree],
      ['@moonweaveai/dsh-agent-loop', AgentLoop],
    ])
    const config = [...modules.keys()].flatMap(name => [
      `- name: 'cordis:${name}'`,
      ...name === '@moonweaveai/dsh-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
      ...name === '@moonweaveai/dsh-agent-loop' ? ['  config:', '    agents: []'] : [],
    ]).join('\n') + '\n'
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, config)
    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    for (const [specifier, plugin] of modules) context.loader.builtins[specifier] = plugin
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const agent = await context.agentLoop.create(SessionId('worktree-loader'), {}, { cwd: repository })
    const invoke = (name: string, agentValue = agent) => context!.tools.execute({
      name: 'create_worktree', callId: ToolCallId(name), arguments: { name }, agent: agentValue, signal: new AbortController().signal,
    })
    const result = await invoke('new-checkout')
    const path = join(repository, '.agents/worktrees/new-checkout')
    expect(result.isError).not.toBe(true)
    expect(result.value).toEqual({ path, branch: 'new-checkout', baseCommit, repositoryRoot: repository })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
    expect(context.workingDirectory.get(agent.session)).toBe(path)
    expect(await readFile(join(path, 'file.txt'), 'utf8')).toBe('committed\n')

    const failure = await context.tools.execute({
      name: 'create_worktree', callId: ToolCallId('no-agent'), arguments: {}, signal: new AbortController().signal,
    })
    expect(failure.isError).toBe(true)
    expect(failure.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).toContain('requires a calling agent')
    expect(context.tools.get('create_worktree')!.presentCall!({ name: 'named' })).toEqual({ card: 'generic', title: 'create_worktree', rawInput: { name: 'named' } })
    const entry = [...context.loader.entries()].find(candidate => candidate.options.name === 'cordis:@moonweaveai/dsh-experimental-tool-worktree')
    await entry!.fiber!.dispose()
    expect(context.tools.schemas().some(tool => tool.name === 'create_worktree')).toBe(false)
  })
})
