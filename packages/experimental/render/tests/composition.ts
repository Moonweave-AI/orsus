/** Boots a test-only `cordis.yml` through the Loader: agent loop, real filesystem, and render over a caller-supplied process module. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import AgentRegistry from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import LocalFileSystem from '@moonweaveai/orsus-fs-local'
import LlmRuntime from '@moonweaveai/orsus-llm'
import LocalSandbox from '@moonweaveai/orsus-sandbox-local'
import SandboxPolicyService from '@moonweaveai/orsus-sandbox-policy'
import SessionStore from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SkillRegistry from '@moonweaveai/orsus-skill'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import WorkingDirectoryService from '@moonweaveai/orsus-working-directory'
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
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-render-loader-')))
  const workspace = join(root, 'environment-workspace')
  await mkdir(workspace)
  const modules = new Map<string, unknown>([
    ['@moonweaveai/orsus-agent', AgentRegistry],
    ['@moonweaveai/orsus-session', SessionStore],
    ['@moonweaveai/orsus-session-projection', SessionProjectionRegistry],
    ['@moonweaveai/orsus-system-prompt', SystemPrompt],
    ['@moonweaveai/orsus-skill', SkillRegistry],
    ['@moonweaveai/orsus-llm', LlmRuntime],
    ['@moonweaveai/orsus-tools', ToolRuntime],
    ['@moonweaveai/orsus-attachment-local', LocalAttachmentStore],
    ['@moonweaveai/orsus-fs-local', LocalFileSystem],
    ['test-environment-processes', processes],
    ['@moonweaveai/orsus-sandbox-local', LocalSandbox],
    ['@moonweaveai/orsus-sandbox-policy', SandboxPolicyService],
    ['@moonweaveai/orsus-working-directory', WorkingDirectoryService],
    ['@moonweaveai/orsus-experimental-render', Render],
    ['@moonweaveai/orsus-agent-loop', AgentLoop],
  ])
  const config = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@moonweaveai/orsus-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@moonweaveai/orsus-agent-loop' ? ['  config:', '    agents: []'] : [],
    ...name === '@moonweaveai/orsus-attachment-local' ? ['  config:', `    orsusHome: ${JSON.stringify(join(root, 'home'))}`] : [],
    ...name === '@moonweaveai/orsus-experimental-render' ? renderConfig : [],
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
