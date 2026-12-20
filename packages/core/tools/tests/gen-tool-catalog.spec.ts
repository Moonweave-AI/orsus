/**
 * Guarantee tests for the tool-schema catalog generator (`scripts/gen-tool-catalog.ts`).
 */

import { describe, expect, it } from 'vitest'
import {
  assertManifestComplete,
  assertToolsHarvested,
  collectToolCatalog,
  render,
  type ToolCatalog,
  type ToolPackage,
} from '../../../../scripts/gen-tool-catalog.ts'

/** JSON Schema shape enough to reach the values AST extraction can't. */
interface JsonSchema {
  type: string
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  enum?: string[]
  required?: string[]
}

describe('gen-tool-catalog collectToolCatalog', () => {
  it('boots every shipped tool package and harvests its model-facing schemas', async () => {
    const catalog = await collectToolCatalog()
    const names = catalog.flatMap(entry => entry.schemas.map(s => s.name)).sort()
    expect(names).toEqual([
      'ask_user_question', 'bash', 'bash', 'bus_list_threads', 'bus_send', 'bus_thread_read', 'canti_activity_undo', 'canti_agent_control', 'canti_agent_dispatch', 'canti_agent_observe',
      'canti_artifact_submit', 'canti_content_edit', 'canti_content_find', 'canti_content_organize', 'canti_content_read',
      'canti_feed_read', 'canti_feed_search', 'canti_project_apply', 'canti_project_plan', 'canti_project_query',
      'canti_project_run', 'canti_review_decide', 'canti_review_request', 'canti_space_apply', 'canti_space_query',
      'canti_task_apply', 'canti_task_plan', 'canti_task_query', 'canti_task_transition', 'canti_team_apply',
      'canti_team_query', 'capability_find', 'capability_request', 'commerce_checkout', 'cordis_inspect_list', 'cordis_inspect_query', 'create_goal', 'create_worktree',
      'data_change_apply', 'data_change_observe', 'data_history_query', 'data_object_read', 'data_reference_resolve',
      'data_snapshot_create', 'data_tree_query', 'dispatch_harness', 'dispatch_swarm_wave', 'edit', 'environment', 'evidence_add', 'evidence_link', 'evidence_query', 'evidence_verify', 'exit_plan_mode',
      'fan_out_harnesses', 'feed_list', 'feed_read', 'feed_search', 'feed_sources', 'feed_subscribe',
      'get_goal', 'glob', 'grep', 'handoff_teammate', 'harness_run_control', 'history_recall', 'interrupt_agent',
      'interrupt_agent', 'job_kill', 'job_list', 'job_output', 'ledger_import', 'ledger_review', 'list_agents', 'list_agents', 'list_harnesses', 'list_mcp_resource_templates',
      'list_mcp_resources', 'list_subagent_models', 'load_workspace_dependencies', 'look', 'lsp', 'memory_consolidate', 'memory_recall', 'memory_remember', 'memory_request_forget', 'notify', 'plugin_manager', 'plugin_market',
      'present', 'project_checkpoint', 'project_command', 'project_execution_next', 'project_graph_changes',
      'project_graph_expand', 'project_graph_inspect', 'project_graph_overview', 'project_graph_path',
      'project_review_request', 'pwsh', 'pwsh', 'query_team_memory', 'ralph', 'read', 'read_image', 'read_mcp_resource',
      'record_team_insight', 'render', 'resident_charter_read', 'run_code',
      'schedule_create', 'schedule_delete', 'schedule_list', 'schedule_update', 'send_message', 'send_message',
      'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace', 'skill',
      'spawn_teammate', 'stagehand_act', 'stagehand_extract', 'stagehand_navigate', 'stagehand_observe',
      'stagehand_screenshot', 'stagehand_tabs', 'str_replace_editor', 'subagent', 'team_task_create', 'team_task_get',
      'team_task_list', 'team_task_update', 'terminal_close', 'terminal_list', 'terminal_open', 'terminal_read',
      'terminal_send', 'terminal_signal', 'todo_write', 'update_goal', 'wait_agent', 'web_fetch', 'web_search', 'workflow',
      'working_directory', 'write',
    ])
    // Every tool carries a JSON-Schema `parameters` object (what the model sees).
    for (const entry of catalog) {
      for (const schema of entry.schemas) {
        expect((schema.parameters as unknown as JsonSchema).type).toBe('object')
      }
    }
    const directory = catalog.find(entry => entry.pkg === '@moonweaveai/orsus-tool-working-directory')
    expect(directory?.sources.working_directory).toBe('packages/session/tool-working-directory/src/index.ts')
    const parameters = directory?.schemas[0]?.parameters
    expect(parameters).toHaveProperty('properties.cd.type', 'string')
    expect(parameters?.required ?? []).not.toContain('cd')
  })

  it('resolves a runtime-spread enum to its literal members (the payoff over AST)', async () => {
    const catalog = await collectToolCatalog()
    const todo = catalog
      .flatMap(entry => entry.schemas)
      .find(s => s.name === 'todo_write')
    // `todo-todo` writes `enum: [...STATUSES]` — a source AST would see the
    // spread, not the values. Booting yields the shipped enum literals.
    const status = (((todo?.parameters as unknown as JsonSchema).properties?.todos)?.items)?.properties?.status
    expect(status?.enum).toEqual(['pending', 'in_progress', 'completed'])
  })

  it('attributes each harvested tool with its registering plugin source', async () => {
    const catalog = await collectToolCatalog()
    const bash = catalog.find(entry => entry.pkg === '@moonweaveai/orsus-tool-bash')
    expect(bash?.sources.bash).toBe('packages/shell/tool-bash/src/index.ts')
    const control = catalog.find(entry => entry.pkg === '@moonweaveai/orsus-tool-subagent-control')
    expect(control?.sources).toEqual({
      harness_run_control: 'packages/subagent/tool-subagent-control/src/harness-control.ts',
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
    })
  })

  it('harvests search tools without depending on the generator process PATH', async () => {
    const oldPath = process.env.PATH
    try {
      process.env.PATH = ''
      const catalog = await collectToolCatalog()
      const search = catalog.find(entry => entry.pkg === '@moonweaveai/orsus-tool-fs-search')
      expect(search?.schemas.map(s => s.name).sort()).toEqual(['glob', 'grep'])
    } finally {
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
    }
  })

  it('records the shipped `subagent_fork` alias in a note (config-driven tool name)', async () => {
    // `tool-subagent`'s registered name is the load-time `toolName` config, so the shipped
    // agents surface this one package as both `subagent` and `subagent_fork`.
    const catalog = await collectToolCatalog()
    const subagent = catalog.find(entry => entry.pkg === '@moonweaveai/orsus-tool-subagent')
    expect(subagent?.schemas.map(s => s.name)).toEqual([
      'dispatch_harness',
      'fan_out_harnesses',
      'list_harnesses',
      'list_subagent_models',
      'subagent',
    ])
    expect(subagent?.note).toMatch(/subagent_fork/)
  })
})

describe('gen-tool-catalog assertManifestComplete', () => {
  it('passes when the manifest lists every on-disk tool package (the default)', () => {
    expect(() => { assertManifestComplete() }).not.toThrow()
  })

  it('throws, naming the omitted package, when a tool package is missing from the manifest', () => {
    // An empty manifest scanned against the real tree: every `tool-*` package
    // is unlisted, so the guard must fire and name them.
    expect(() => { assertManifestComplete([]) }).toThrow(/not in the boot manifest/)
    expect(() => { assertManifestComplete([]) }).toThrow(/tool-bash/)
  })
})

describe('gen-tool-catalog assertToolsHarvested', () => {
  const entry: ToolPackage = {
    pkg: '@moonweaveai/orsus-tool-demo',
    dir: 'tool-demo',
    source: 'packages/demo/tool-demo/src/index.ts',
    requires: ['ctx.tools', 'ctx.somethingUnmounted'],
    writes: ['tool/result'],
    mount: () => Promise.resolve(),
  }

  it('accepts a boot that registered at least one tool', () => {
    expect(() => { assertToolsHarvested(entry, 1) }).not.toThrow()
  })

  it('throws, naming the package and its requirements, when a boot registers nothing', () => {
    // The failure this guards is silent by construction: the package is in the
    // manifest, its plugin merely stays PENDING on an unmounted service, and the
    // catalog would ship without its tools while every gate stays green.
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/@moonweaveai\/orsus-tool-demo booted without registering a single tool/)
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/ctx.somethingUnmounted/)
  })
})

describe('gen-tool-catalog render', () => {
  it('emits a package heading, a tool heading, and a json schema fence', () => {
    const catalog: ToolCatalog = [
      {
        pkg: '@moonweaveai/orsus-tool-demo',
        sources: { demo: 'packages/demo/tool-demo/src/index.ts' },
        requires: ['ctx.tools'],
        writes: ['tool/result'],
        schemas: [{ name: 'demo', description: 'A demo tool.', parameters: { type: 'object', properties: {} } }],
      },
    ]
    const md = render(catalog)
    expect(md).toContain('| `@moonweaveai/orsus-tool-demo` | `demo` | `ctx.tools` | `tool/result` |')
    expect(md).toContain('## `@moonweaveai/orsus-tool-demo`')
    expect(md).toContain('### `demo`')
    expect(md).toContain('A demo tool.')
    expect(md).toContain('```json')
    expect(md).toContain('Source: [`packages/demo/tool-demo/src/index.ts`]')
  })
})
