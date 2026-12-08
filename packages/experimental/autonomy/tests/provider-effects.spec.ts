/** The effect each shipped tool provider attests for its tools and calls. */

import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime, { type ToolEffect } from '@moonweaveai/orsus-tools'
import * as ToolBash from '@moonweaveai/orsus-tool-bash'
import * as ToolFs from '@moonweaveai/orsus-tool-fs'
import * as ToolFsSearch from '@moonweaveai/orsus-tool-fs-search'
import * as ToolPwsh from '@moonweaveai/orsus-tool-pwsh'
import * as ToolSkill from '@moonweaveai/orsus-tool-skill'
import * as ToolEditor from '@moonweaveai/orsus-tool-str-replace-editor'
import * as ToolTodo from '@moonweaveai/orsus-tool-todo'
import * as ToolWeb from '@moonweaveai/orsus-tool-web'
import * as ToolMemory from '@moonweaveai/orsus-experimental-tool-memory'

type Plugin = Parameters<Context['plugin']>[0]

/** Mount one provider over services it only reads at registration. */
async function mount(provider: Plugin, config: object, services: readonly string[]): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, { mode: 'native' })
  const stub = {
    sandboxMode: undefined, sandboxModes: [], get: () => undefined, register: () => () => {}, on: () => () => {},
    list: () => [], providers: () => [], capabilities: () => ({}),
  }
  for (const service of services) ctx.provide(service as 'fs', stub as never)
  await ctx.plugin(provider, config)
  return ctx
}

const CASES: readonly [string, Plugin, object, readonly string[], Record<string, [unknown, ToolEffect][]>][] = [
  ['@moonweaveai/orsus-tool-fs', ToolFs, ToolFs.Config({}), ['fs', 'workingDirectory'], {
    read: [[{}, 'read']], write: [[{}, 'write']], edit: [[{}, 'write']],
  }],
  ['@moonweaveai/orsus-tool-fs-search', ToolFsSearch, ToolFsSearch.Config({ sampleOverCapGlobResults: false }), ['subprocess', 'workingDirectory'], {
    grep: [[{}, 'read']], glob: [[{}, 'read']],
  }],
  ['@moonweaveai/orsus-tool-str-replace-editor', ToolEditor, ToolEditor.Config({}), ['fs'], {
    str_replace_editor: [
      [{ command: 'view' }, 'read'], [{ command: 'create' }, 'write'], [{ command: 'str_replace' }, 'write'],
      [{ command: 'insert' }, 'write'], [{}, 'write'],
    ],
  }],
  ['@moonweaveai/orsus-tool-bash', ToolBash, ToolBash.Config({}), ['shell', 'shellEnv', 'workingDirectory'], {
    bash: [[{ command: 'cat file' }, 'write']],
  }],
  ['@moonweaveai/orsus-tool-pwsh', ToolPwsh, ToolPwsh.Config({}), ['shell', 'shellEnv', 'workingDirectory'], {
    pwsh: [[{ command: 'Get-Content file' }, 'write']],
  }],
  ['@moonweaveai/orsus-tool-web', ToolWeb, ToolWeb.Config({}), ['web'], {
    web_search: [[{}, 'read']], web_fetch: [[{}, 'read']],
  }],
  ['@moonweaveai/orsus-tool-todo', ToolTodo, ToolTodo.Config({ allowParallelInProgress: false }), ['sessionProjections'], { todo_write: [[{}, 'write']] }],
  ['@moonweaveai/orsus-tool-skill', ToolSkill, ToolSkill.Config({}), ['agents', 'skills', 'workingDirectory'], { skill: [[{}, 'read']] }],
  ['@moonweaveai/orsus-experimental-tool-memory', ToolMemory, ToolMemory.Config({}), ['memory', 'residentMemory'], {
    memory_consolidate: [[{}, 'write']], memory_recall: [[{}, 'read']], memory_remember: [[{}, 'write']], memory_request_forget: [[{}, 'write']],
  }],
]

describe('shipped tool providers', () => {
  it.each(CASES)('%s attests the effect of every tool it registers', async (plugin, provider, config, services, expected) => {
    const ctx = await mount(provider, config, services)
    try {
      expect(ctx.tools.schemas().map(schema => schema.name).sort()).toEqual(Object.keys(expected).sort())
      for (const [name, calls] of Object.entries(expected)) {
        const definition = ctx.tools.get(name)!
        for (const [args, effect] of calls) {
          expect(ctx.tools.effectLease(definition, args), `${name} ${JSON.stringify(args)}`)
            .toMatchObject({ plugin, effect, intrinsic: false })
        }
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
