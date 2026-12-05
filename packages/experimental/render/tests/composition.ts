/** Boots a test-only `cordis.yml` through the Loader: agent loop, real filesystem, and render over a caller-supplied process module. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import AgentRegistry from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import LocalAttachmentStore from '@moonweaveai/dsh-attachment-local'
import LocalFileSystem from '@moonweaveai/dsh-fs-local'
import LlmRuntime from '@moonweaveai/dsh-llm'
import LocalSandbox from '@moonweaveai/dsh-sandbox-local'
import SandboxPolicyService from '@moonweaveai/dsh-sandbox-policy'
import SessionStore from '@moonweaveai/dsh-session'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import SkillRegistry from '@moonweaveai/dsh-skill'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
import WorkingDirectoryService from '@moonweaveai/dsh-working-directory'
import * as Render from '../src/index.ts'

/** A booted composition and its temporary workspace. */
export interface Composition {
  readonly context: Context
  /** Absolute workspace directory on the real filesystem. */
  readonly workspace: string
  /** Dispose every plugin and remove the temporary directory. */
  dispose(): Promise<void>
}

/**
 * Boot the composition.
 * @param processes - plugin module registered as the `subprocess` service of the test environment.
 * @param renderConfig - indented YAML lines appended to the render entry (for example `['  config:', '    world: realm']`).
 * @returns the running context, its workspace, and a disposer.
 */
export async function bootComposition(processes: unknown, renderConfig: string[]): Promise<Composition> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-render-loader-')))
  const workspace = join(root, 'environment-workspace')
  await mkdir(workspace)
  const modules = new Map<string, unknown>([
    ['@moonweaveai/dsh-agent', AgentRegistry],
    ['@moonweaveai/dsh-session', SessionStore],
    ['@moonweaveai/dsh-session-projection', SessionProjectionRegistry],
    ['@moonweaveai/dsh-system-prompt', SystemPrompt],
    ['@moonweaveai/dsh-skill', SkillRegistry],
    ['@moonweaveai/dsh-llm', LlmRuntime],
    ['@moonweaveai/dsh-tools', ToolRuntime],
    ['@moonweaveai/dsh-attachment-local', LocalAttachmentStore],
    ['@moonweaveai/dsh-fs-local', LocalFileSystem],
    ['test-environment-processes', processes],
    ['@moonweaveai/dsh-sandbox-local', LocalSandbox],
    ['@moonweaveai/dsh-sandbox-policy', SandboxPolicyService],
    ['@moonweaveai/dsh-working-directory', WorkingDirectoryService],
    ['@moonweaveai/dsh-experimental-render', Render],
    ['@moonweaveai/dsh-agent-loop', AgentLoop],
  ])
  const config = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@moonweaveai/dsh-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@moonweaveai/dsh-agent-loop' ? ['  config:', '    agents: []'] : [],
    ...name === '@moonweaveai/dsh-attachment-local' ? ['  config:', `    dshHome: ${JSON.stringify(join(root, 'home'))}`] : [],
    ...name === '@moonweaveai/dsh-experimental-render' ? renderConfig : [],
  ]).join('\n') + '\n'
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, config)
  const context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) context.loader.builtins[specifier] = plugin
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return {
    context,
    workspace,
    async dispose() {
      await context.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}
