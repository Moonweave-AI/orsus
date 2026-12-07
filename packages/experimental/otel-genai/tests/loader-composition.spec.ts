/** A real Loader mounts the plugin namespace from `cordis.yml`, disabled and enabled over memory exporters. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader from '@moonweaveai/cordis-plugin-loader'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import * as GenAi from '../src/index.ts'
import { MemoryOTel, ToolCallId, fakeOf, resetExporters } from './support.ts'

let ctx: Context | undefined
let root: string | undefined
beforeEach(() => { resetExporters() })
afterEach(async () => {
  await ctx?.fiber.dispose()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  ctx = undefined
  root = undefined
})

async function load(pluginConfig: string[]): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-otel-genai-loader-'))
  const modules = new Map<string, unknown>([
    ['@moonweaveai/cantilune-otel', MemoryOTel],
    ['@moonweaveai/cantilune-session', SessionStore],
    ['@moonweaveai/cantilune-tools', ToolRuntime],
    ['@moonweaveai/cantilune-experimental-otel-genai', GenAi],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...modules.keys()].flatMap(name => [
    `- name: '${name}'`,
    ...name === '@moonweaveai/cantilune-experimental-otel-genai' ? ['  config:', ...pluginConfig.map(line => `    ${line}`)] : [],
  ]).join('\n') + '\n')
  const context = ctx = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.internal = fakeOf<NonNullable<typeof context.loader.internal>>({
    version: 'v2',
    import: (specifier: string) => {
      if (!modules.has(specifier)) return Promise.reject(new Error(`Unexpected fixture module: ${specifier}`))
      return Promise.resolve(modules.get(specifier))
    },
  })
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  for (const entry of context.loader.entries()) await entry.fiber?.await()
  return context
}

it('mounts disabled from cordis.yml and exports nothing', async () => {
  const context = await load(['enabled: false'])
  const session = context.sessions.create(SessionId('loader-off'))
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await context.fiber.dispose()
  ctx = undefined
  expect(MemoryOTel.spans).toEqual([])
})

it('mounts enabled from cordis.yml, exports spans, and names an unregistered tool unknown_tool', async () => {
  const context = await load(['enabled: true', 'tracesUrl: http://127.0.0.1:1/v1/traces'])
  const session = context.sessions.create(SessionId('loader-on'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('call-1'), name: 'not_a_registered_tool', arguments: '{}' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await context.fiber.dispose()
  ctx = undefined
  expect(MemoryOTel.spans.map(span => span.name).sort()).toEqual(['chat', 'dsh.agent.step', 'execute_tool unknown_tool', 'invoke_agent'])
})
