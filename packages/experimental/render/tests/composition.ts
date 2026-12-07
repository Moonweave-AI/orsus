/** Boots a test-only `cordis.yml` through the Loader: agent loop, real filesystem, and render over a caller-supplied process module. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import AgentRegistry from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import LocalFileSystem from '@moonweaveai/cantilune-fs-local'
import LlmRuntime from '@moonweaveai/cantilune-llm'
import LocalSandbox from '@moonweaveai/cantilune-sandbox-local'
import SandboxPolicyService from '@moonweaveai/cantilune-sandbox-policy'
import SessionStore from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SkillRegistry from '@moonweaveai/cantilune-skill'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import WorkingDirectoryService from '@moonweaveai/cantilune-working-directory'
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
    ['@moonweaveai/cantilune-agent', AgentRegistry],
    ['@moonweaveai/cantilune-session', SessionStore],
    ['@moonweaveai/cantilune-session-projection', SessionProjectionRegistry],
    ['@moonweaveai/cantilune-system-prompt', SystemPrompt],
    ['@moonweaveai/cantilune-skill', SkillRegistry],
    ['@moonweaveai/cantilune-llm', LlmRuntime],
    ['@moonweaveai/cantilune-tools', ToolRuntime],
    ['@moonweaveai/cantilune-attachment-local', LocalAttachmentStore],
    ['@moonweaveai/cantilune-fs-local', LocalFileSystem],
    ['test-environment-processes', processes],
    ['@moonweaveai/cantilune-sandbox-local', LocalSandbox],
    ['@moonweaveai/cantilune-sandbox-policy', SandboxPolicyService],
    ['@moonweaveai/cantilune-working-directory', WorkingDirectoryService],
    ['@moonweaveai/cantilune-experimental-render', Render],
    ['@moonweaveai/cantilune-agent-loop', AgentLoop],
  ])
  const config = [...modules.keys()].flatMap(name => [
    `- name: 'cordis:${name}'`,
    ...name === '@moonweaveai/cantilune-sandbox-policy' ? ['  config:', '    mode: danger-full-access'] : [],
    ...name === '@moonweaveai/cantilune-agent-loop' ? ['  config:', '    agents: []'] : [],
    ...name === '@moonweaveai/cantilune-attachment-local' ? ['  config:', `    dshHome: ${JSON.stringify(join(root, 'home'))}`] : [],
    ...name === '@moonweaveai/cantilune-experimental-render' ? renderConfig : [],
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
