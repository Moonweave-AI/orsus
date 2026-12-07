/**
 * Real-renderer run. It needs a container runtime and an image that provides the renderers; without both, the suite skips.
 * Set `DSH_RENDER_E2E_IMAGE` to an image with `dot` and `python3` (for example an environment image that ships the renderer set).
 * The renderer processes run in `docker run --rm --network none` containers over the temporary workspace, never on the Host.
 */

import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import LocalSubprocessRuntime from '@moonweaveai/cantilune-subprocess-local'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import { bootComposition } from './composition.ts'
import type { Composition } from './composition.ts'

const IMAGE = process.env.DSH_RENDER_E2E_IMAGE

function engineAnswers(): boolean {
  if (process.platform === 'win32') return false
  return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 5000, stdio: 'ignore' }).status === 0
}

const skipReason = IMAGE === undefined || IMAGE === '' ? 'DSH_RENDER_E2E_IMAGE names no renderer image' : engineAnswers() ? undefined : 'no container engine answers'

/** The test environment: every renderer process runs inside a container over the workspace. */
class ContainerProcesses extends LocalSubprocessRuntime {
  override resolveExecutable(command: string): Promise<string> {
    return Promise.resolve(command)
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const cwd = spec.cwd
    const env = Object.entries(spec.env ?? {}).flatMap(([name, value]) => ['-e', `${name}=${value}`])
    const user = process.getuid === undefined ? [] : ['--user', `${process.getuid()}:${process.getgid?.() ?? 0}`]
    const argv = ['docker', 'run', '--rm', '--init', '--network', 'none', ...user, '-v', `${cwd}:${cwd}`, '-w', cwd, ...env, IMAGE as string, ...spec.argv]
    return super.spawn({ ...spec, argv, env: {} })
  }
}

let booted: Composition | undefined
afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe.skipIf(skipReason !== undefined)(`real renderers in a container (${skipReason ?? 'ready'})`, () => {
  async function render(args: object): Promise<{ isError?: boolean; text: string }> {
    booted ??= await bootComposition(ContainerProcesses, ['  config:', '    world: realm'])
    const agent = await booted.context.agentLoop.create(SessionId('render-e2e'), {}, { cwd: booted.workspace })
    const result = await booted.context.tools.execute({ name: 'render', callId: ToolCallId('e2e'), arguments: args, agent, signal: AbortSignal.timeout(120_000) })
    return { isError: result.isError, text: JSON.stringify(result.content) }
  }

  it('renders a graph to a PNG in the workspace', async () => {
    const result = await render({ kind: 'graphviz', source: 'digraph { a -> b }', options: { name: 'real' } })
    expect(result.isError).toBeFalsy()
    expect(result.text).toContain('graphviz -> .cantilune/render/real.png')
    const png = await readFile(join((booted as Composition).workspace, '.cantilune/render/real.png'))
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
  })

  it('reports the line Graphviz printed for a broken graph', async () => {
    const result = await render({ kind: 'graphviz', source: 'digraph {\n  a -> b\n  }}\n', options: { name: 'broken' } })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('RENDER_SYNTAX_ERROR in graphviz source at line 3')
  })

  it('reports the line Python printed for a broken matplotlib script', async () => {
    const result = await render({ kind: 'matplotlib', source: 'values = [1, 2, 3\nprint(values)\n', options: { name: 'py' } })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('RENDER_SYNTAX_ERROR in matplotlib source at line')
  })
})
