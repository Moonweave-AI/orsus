/** The organization system bundle composes the resident stack, organization services, and mountable Web pages in order. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import * as yaml from 'js-yaml'
import { Config as todoConfig } from '@moonweaveai/orsus-tool-todo'
import { Config as agentBusConfig } from '@moonweaveai/orsus-experimental-agent-bus'
import { Config as automationsConfig } from '@moonweaveai/orsus-experimental-automations'
import { Config as budgetConfig } from '@moonweaveai/orsus-experimental-budget'
import { Config as dutyConfig } from '@moonweaveai/orsus-experimental-duty'
import { Config as memoryPipelineConfig } from '@moonweaveai/orsus-experimental-memory-pipeline'
import { Config as orgConfig } from '@moonweaveai/orsus-experimental-org'
import { Config as residentConfig } from '@moonweaveai/orsus-experimental-resident'

interface Row {
  id: string
  name: string
  disabled?: unknown
  inject?: string[]
  config?: Record<string, unknown> & { plugins?: readonly Row[] }
}
interface Expression { __jsExpr: string }
type Env = Record<string, string | undefined>

interface PatchDocEntry {
  insert?: Row[]
  id?: string
  disabled?: unknown
  config?: Record<string, unknown>
}

function loadPatch(path: string): PatchDocEntry[] {
  const parsed = yaml.load(readFileSync(new URL(path, import.meta.url), 'utf8'), { schema: entryListSchema }) as PatchDocEntry[]
  expect(parsed.length).toBeGreaterThanOrEqual(1)
  return parsed
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  private?: boolean
  publishConfig?: { access?: string }
  orsus?: { bundle?: { patch?: string } }
  dependencies?: Record<string, string>
}
const patchEntries = loadPatch('../cordis.patch.yml')
const rows = patchEntries[0]!.insert!
const row = (id: string): Row => rows.find(entry => entry.id === id)!
const patchEntry = (id: string): PatchDocEntry => patchEntries.find(entry => entry.id === id)!

/** Evaluate a `!!js` node against a fake process environment, as the loader does at activation. */
function evaluate(value: unknown, env: Env, profile?: { name: string; ipc: boolean }): unknown {
  if (typeof value === 'object' && value !== null && '__jsExpr' in value) {
    // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- Runs the profile's !!js node as the loader does.
    return new Function('process', 'ctx', `return (${(value as Expression).__jsExpr})`)(
      { env, ...(profile?.ipc ? { send() {} } : {}) }, { get: (key: string) => key === 'profileContext' ? profile : undefined },
    )
  }
  if (Array.isArray(value)) return value.map(item => evaluate(item, env))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, evaluate(child, env)]))
  }
  return value
}

describe('organization system profile bundle', () => {
  it('mounts the environment service before the host-bound binding row', () => {
    const ids = rows.map(entry => entry.id)
    expect(ids.indexOf('environment')).toBeLessThan(ids.indexOf('environment-binding'))
    expect(row('environment-binding').name).toBe('@moonweaveai/orsus-experimental-environment/binding')
    expect(row('environment-binding').config).toEqual({ mode: 'host' })
  })

  it('routes host browser actions to the isolated tab only when the desktop IPC provider is mounted', () => {
    for (const name of ['desktop', 'web']) {
      for (const ipc of [true, false]) {
        const enabled = name === 'desktop' && ipc
        const profile = { name, ipc }
        expect(evaluate(row('browser-use-electron-tab').disabled, {}, profile)).toBe(!enabled)
        expect(evaluate(row('browser-use-env').config?.['useAgentTabForHost'], {}, profile)).toBe(enabled)
      }
    }
  })

  it('declares a public bundle whose dependencies are exactly the mounted packages', () => {
    expect(manifest.private).toBeUndefined()
    expect(manifest.publishConfig?.access).toBe('public')
    expect(manifest.orsus?.bundle?.patch).toBe('./cordis.patch.yml')
    const preset = row('preset-resident')
    expect(patchEntry('ui-agent-preset').config).toEqual({ showInConversation: false })
    expect(preset.config).toMatchObject({ id: 'resident', listed: false, plugins: [
      { name: '@moonweaveai/orsus-agent-instructions', config: { maxBytes: 65536 } },
      { name: '@moonweaveai/orsus-skill-filesystem', config: { includeDefaultRoots: true } },
      { name: '@moonweaveai/orsus-time-context' },
      { name: '@moonweaveai/orsus-tool-skill' },
      { name: '@moonweaveai/orsus-tool-bash' }, { name: '@moonweaveai/orsus-tool-pwsh' },
      { name: '@moonweaveai/orsus-tool-jobs' }, { name: '@moonweaveai/orsus-tool-schedule' },
      { name: '@moonweaveai/orsus-tool-goal' },
      { name: '@moonweaveai/orsus-tool-fs' }, { name: '@moonweaveai/orsus-tool-fs-search' },
      { name: '@moonweaveai/orsus-tool-web', config: { fetch: true } }, { name: '@moonweaveai/orsus-tool-todo' },
      { id: 'compaction', name: 'cordis:group' },
      { id: 'delegation', name: 'cordis:group' },
    ] })
    const presetRows = preset.config?.plugins ?? []
    expect(todoConfig(presetRows.find(entry => entry.id === 'tool-todo')?.config as Parameters<typeof todoConfig>[0])).toEqual({ allowParallelInProgress: false })
    const creator = row('preset-automation-rule')
    expect(creator.config).toMatchObject({ id: 'automation-rule', listed: false, lockSelection: true, plugins: [{ name: '@moonweaveai/orsus-persona' }] })
    const expandGroup = (entry: Row): readonly Row[] => entry.name === 'cordis:group' && Array.isArray(entry.config)
      ? (entry.config as readonly Row[])
      : [entry]
    const pluginRows = rows.flatMap(entry => [entry, ...(entry.config?.plugins ?? []).flatMap(expandGroup)])
    const packages = new Set([...pluginRows.map(entry => entry.name.split('/').slice(0, 2).join('/')), '@moonweaveai/orsus-client-connection', '@moonweaveai/orsus-client-ui-sidebar-browser'])
    expect(Object.keys(manifest.dependencies!).sort()).toEqual([...packages].sort())
    for (const dependency of Object.values(manifest.dependencies!)) expect(dependency).toBe('workspace:*')
  })

  it('mounts the resident stack before organization services and verifies owner prompts', () => {
    expect(rows.slice(0, 10).map(entry => entry.id)).toEqual([
      'resident', 'autonomy', 'human-inbox', 'memory-pipeline', 'tool-memory', 'tool-resident',
      'space-peer-auth', 'resident-profile-controller', 'command-palette', 'client-ui-knowledge',
    ])
    expect(row('autonomy').config).toEqual({ verifyHumanPrompts: true })
    expect(evaluate(row('space-peer-auth').config, {})).toEqual({ localOwner: { spaceId: undefined, bindOrganization: true, waitForOrganizationPages: true } })
  })

  it('lists services after the services they inject and pages after the Host services they read', () => {
    const ids = rows.map(entry => entry.id)
    const before = (first: string, second: string): void => { expect(ids.indexOf(first)).toBeLessThan(ids.indexOf(second)) }
    before('human-inbox', 'org')
    before('resident', 'duty')
    before('org', 'agent-bus')
    before('agent-bus', 'space-chat')
    before('duty', 'automations')
    before('agent-bus', 'tool-agent-bus')
    before('space-peer-auth', 'client-ui-home-inbox')
    before('workspace-domain', 'client-workspace-store')
    before('environment', 'environment-egress')
    before('environment-egress', 'environment-docker')
    before('environment', 'environment-ssh')
    before('environment-binding', 'tool-environment')
    before('remote-helper', 'browser-use-env')
    before('computer-use', 'computer-use-env')
    before('remote-helper', 'mcp-environment')
    before('evidence', 'verify')
    before('evidence', 'deep-research')
    before('evidence', 'evolve')
    before('capability-catalog', 'workspace-people')
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('mounts no removed organization package', () => {
    expect(rows.map(entry => entry.id).filter(id => ['task-market', 'rituals', 'a2a', 'tool-workforce'].includes(id))).toEqual([])
  })

  it('disables the plain web pages that its own Customize, Automations, and Files pages replace', () => {
    const parsed = yaml.load(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), { schema: entryListSchema }) as Row[]
    for (const replaced of ['ui-schedule', 'ui-sidebar-files']) {
      expect(parsed.find(entry => entry.id === replaced)?.disabled).toBe(true)
    }
    // The plugin manager stays loaded for its settings forms, which Customize shows on its own page.
    expect(parsed.find(entry => entry.id === 'ui-plugin-manager')).toMatchObject({ config: { page: false } })
  })

  it('mounts every organization page, binding Goals to the local or configured Space', () => {
    const pages = rows.filter(entry => entry.id.startsWith('client-ui-')).map(entry => entry.id)
    expect(pages).toEqual([
      'client-ui-knowledge', 'client-ui-screen-bar', 'client-ui-work', 'client-ui-comms', 'client-ui-home-inbox',
      'client-ui-space-views', 'client-ui-docs', 'client-ui-people', 'client-ui-customize',
      'client-ui-code-review', 'client-ui-files', 'client-ui-session-workbench', 'client-ui-environment-view', 'client-ui-goals-dashboards',
    ])
    expect(row('command-palette').name).toBe('@moonweaveai/orsus-experimental-client-ui-command-palette')
    expect(row('client-workspace-store').name).toBe('@moonweaveai/orsus-experimental-client-workspace-store')
    expect(row('client-ui-work').name).toBe('@moonweaveai/orsus-experimental-client-ui-work')
    expect(evaluate(row('client-ui-goals-dashboards').config, {})).toMatchObject({ spaceId: '$local' })
    expect(evaluate(row('client-ui-goals-dashboards').config, { ORSUS_ORG_SPACE_ID: 'space-1' })).toMatchObject({ spaceId: 'space-1' })
  })

  describe.each([
    ['without overrides', {}, '$local', ''],
    ['with both overrides', { ORSUS_ORG_OWNER_PRINCIPAL: 'alice', ORSUS_ORG_TRIAGE_MODEL: 'openai/gpt-mini' }, 'alice', 'openai/gpt-mini'],
    ['with blank overrides', { ORSUS_ORG_OWNER_PRINCIPAL: '', ORSUS_ORG_TRIAGE_MODEL: '' }, '$local', ''],
  ])('resolved configuration %s', (_label, env, owner, triage) => {
    /** Resolve a row's config and name the validator input type it must satisfy. */
    const resolved = <Input>(_validator: (input: Input) => unknown, id: string): Input => evaluate(row(id).config ?? {}, env) as Input

    it('validates every configured row against its package schema', () => {
      expect(residentConfig(resolved(residentConfig, 'resident'))).toMatchObject({
        maxResidents: 24, requireToolPolicy: true, requireReadIsolation: true,
        requireBudgetAdmission: true, requireWorkforceAdmission: true,
      })
      expect(orgConfig(resolved(orgConfig, 'org'))).toEqual({ ownerPrincipal: owner })
      expect(row('workforce').config).toEqual({ credentials: { residentOpenNames: ['ORSUS_API_KEY'] } })
      expect(dutyConfig(resolved(dutyConfig, 'duty'))).toMatchObject({ triageModel: triage })
      expect(budgetConfig(resolved(budgetConfig, 'budget'))).toEqual({
        breakerWindowMinutes: 15, residentBackfill: { dailyCostLimitUsd: 5, monthlyDays: 30, breakerDailyFraction: 0.5 },
      })
      expect(agentBusConfig(resolved(agentBusConfig, 'agent-bus')))
        .toEqual({ maxHop: 6, perThreadTokenBudget: 200_000, perPairMessagesPerHour: 30 })
      const memRow = row('memory-pipeline')
      expect(memRow.name).toBe('@moonweaveai/orsus-experimental-memory-pipeline')
      expect((memRow.config?.path as Expression | undefined)?.__jsExpr).toContain('agent-memory.sqlite')
      expect(memRow.config?.legacySqlitePath).toBeUndefined()
      expect(memoryPipelineConfig({
        storageMode: 'embedded',
      })).toMatchObject({ storageMode: 'embedded' })
    })

    it('keeps autonomy conservative', () => {
      expect(dutyConfig(resolved(dutyConfig, 'duty'))).toMatchObject({
        heartbeatMinutes: 60, globalDailyActivationCap: 100, maxConcurrentThreads: 2, digestOnlyDays: 14,
      })
      expect(automationsConfig(resolved(automationsConfig, 'automations')).httpAllowedHosts.get()).toEqual([])
    })
  })

  it('rejects a blank owner principal the way the plugins do', () => {
    expect(() => orgConfig({ ownerPrincipal: '' })).toThrow()
    expect(() => dutyConfig({ triageModel: ' ' })).toThrow()
  })

  it('mounts durable SQLite storage, switches storage-domain to sqlite, and mounts plugin-market', () => {
    const parsed = yaml.load(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), { schema: entryListSchema }) as {
      insert?: Row[]
      id?: string
      disabled?: unknown
      config?: Record<string, unknown>
    }[]
    expect(row('storage-sqlite').name).toBe('@moonweaveai/orsus-storage-sqlite')
    expect((row('storage-sqlite').config?.path as Expression | undefined)?.__jsExpr).toContain('orsus.sqlite')
    expect(row('plugin-market').name).toBe('@moonweaveai/orsus-plugin-market')
    const domainOverride = parsed.find(entry => entry.id === 'storage-domain')
    expect(domainOverride?.config).toEqual({ backend: 'sqlite' })
    for (const retired of ['orsus-space', 'orsus-content', 'orsus-work', 'orsus-agency', 'harness-dev-context']) {
      expect(parsed.find(entry => entry.id === retired)?.disabled).toBe(true)
    }
    const permissionOverride = parsed.find(entry => entry.id === 'permission')
    expect(permissionOverride?.config).toMatchObject({
      defaultPreset: 'workspace-write',
      presets: {
        'read-only': { sandbox: 'read-only', approval: 'ask', name: 'Ask for approval' },
        'workspace-write': { sandbox: 'workspace-write', approval: 'auto', name: 'Approve for me' },
        'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'Full access' },
      },
    })
    const promptOverride = parsed.find(entry => entry.id === 'system-prompt')
    expect(promptOverride?.config?.includeRichLayoutGuidance).toBe(false)
    const prefix = typeof promptOverride?.config?.personaPrefix === 'string' ? promptOverride.config.personaPrefix : ''
    expect(prefix).toContain('feed_search')
    expect(prefix).toContain('workspace_act')
    expect(prefix).toContain('memory_recall')
    expect(prefix).toContain('fan_out_harnesses')
    expect(row('worktree').name).toBe('@moonweaveai/orsus-experimental-worktree')
    // Installed command-line agents work without a plugin of their own.
    for (const id of ['subagent-claude-code', 'subagent-codex']) expect(row(id).config).toEqual({ forwardApprovals: true })
    expect(row('subagent-acp-opencode').config).toEqual({ preset: 'opencode', permission: 'orsus-approval' })
    expect(row('subagent-acp-antigravity').config).toEqual({ preset: 'antigravity', permission: 'orsus-approval' })
    expect(row('subagent-acp-gemini').config).toEqual({ preset: 'gemini-cli', permission: 'orsus-approval' })
    expect(row('heartbeat').config).toEqual({ enableDefaultAgendas: true, dreamerAutoEnabled: false })
    const standardOverride = parsed.find(entry => entry.id === 'preset-standard')
    const standardPlugins = (standardOverride?.config?.plugins ?? []) as readonly { id?: string }[]
    expect(standardPlugins.some(entry => entry.id === 'persona')).toBe(false)
  })

  it('mounts the watchdog only when its credential variable is set', () => {
    const disabled = (env: Env): unknown => evaluate(row('watchdog').disabled, env)
    expect(disabled({})).toBe(true)
    expect(disabled({ ORSUS_WATCHDOG_TOKEN: '' })).toBe(true)
    expect(disabled({ ORSUS_WATCHDOG_TOKEN: 'a'.repeat(64) })).toBe(false)
    expect(row('watchdog').config).toBeUndefined()
  })
})
