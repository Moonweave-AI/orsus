/** The organization system bundle composes the resident stack, organization services, and mountable Web pages in order. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import * as yaml from 'js-yaml'
import { Config as todoConfig } from '@moonweaveai/dsh-tool-todo'
import { Config as a2aConfig } from '@moonweaveai/dsh-experimental-a2a'
import { Config as agentBusConfig } from '@moonweaveai/dsh-experimental-agent-bus'
import { Config as automationsConfig } from '@moonweaveai/dsh-experimental-automations'
import { Config as budgetConfig } from '@moonweaveai/dsh-experimental-budget'
import { Config as dutyConfig } from '@moonweaveai/dsh-experimental-duty'
import { Config as orgConfig } from '@moonweaveai/dsh-experimental-org'
import { Config as residentConfig } from '@moonweaveai/dsh-experimental-resident'
import { Config as ritualsConfig } from '@moonweaveai/dsh-experimental-rituals'
import { Config as workforceConfig } from '@moonweaveai/dsh-experimental-workforce'

interface Row {
  id: string
  name: string
  disabled?: unknown
  inject?: string[]
  config?: Record<string, unknown> & { plugins?: readonly Row[] }
}
interface Expression { __jsExpr: string }
type Env = Record<string, string | undefined>

function load(path: string): Row[] {
  const parsed = yaml.load(readFileSync(new URL(path, import.meta.url), 'utf8'), { schema: entryListSchema }) as { insert?: Row[] }[]
  expect(parsed).toHaveLength(1)
  return parsed[0]!.insert!
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  private?: boolean
  publishConfig?: { access?: string }
  dsh?: { bundle?: { patch?: string } }
  dependencies?: Record<string, string>
}
const rows = load('../cordis.patch.yml')
const row = (id: string): Row => rows.find(entry => entry.id === id)!

/** Evaluate a `!!js` node against a fake process environment, as the loader does at activation. */
function evaluate(value: unknown, env: Env): unknown {
  if (typeof value === 'object' && value !== null && '__jsExpr' in value) {
    return new Function('process', `return (${(value as Expression).__jsExpr})`)({ env })
  }
  if (Array.isArray(value)) return value.map(item => evaluate(item, env))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, evaluate(child, env)]))
  }
  return value
}

describe('organization system profile bundle', () => {
  it('declares a public bundle whose dependencies are exactly the mounted packages', () => {
    expect(manifest.private).toBeUndefined()
    expect(manifest.publishConfig?.access).toBe('public')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const preset = row('preset-resident')
    expect(preset.config).toMatchObject({ id: 'resident', plugins: [
      { name: '@moonweaveai/dsh-skill-filesystem', config: { includeDefaultRoots: false } },
      { name: '@moonweaveai/dsh-tool-skill' },
      { name: '@moonweaveai/dsh-tool-bash' }, { name: '@moonweaveai/dsh-tool-pwsh' },
      { name: '@moonweaveai/dsh-tool-fs' }, { name: '@moonweaveai/dsh-tool-fs-search' },
      { name: '@moonweaveai/dsh-tool-web', config: { fetch: true } }, { name: '@moonweaveai/dsh-tool-todo' },
    ] })
    const presetRows = preset.config?.plugins ?? []
    expect(todoConfig(presetRows.find(entry => entry.id === 'tool-todo')?.config as Parameters<typeof todoConfig>[0])).toEqual({ allowParallelInProgress: false })
    const creator = row('preset-automation-rule')
    expect(creator.config).toMatchObject({ id: 'automation-rule', listed: false, lockSelection: true, plugins: [{ name: '@moonweaveai/dsh-persona' }] })
    const pluginRows = rows.flatMap(entry => [entry, ...entry.config?.plugins ?? []])
    const packages = new Set(pluginRows.map(entry => entry.name))
    expect(Object.keys(manifest.dependencies!).sort()).toEqual([...packages].sort())
    for (const dependency of Object.values(manifest.dependencies!)) expect(dependency).toBe('workspace:*')
  })

  it('repeats the org-profile rows unchanged so it can replace that bundle', () => {
    const residentStack = load('../../org-profile/cordis.patch.yml')
    const shared = rows.slice(0, residentStack.length).map((row) => {
      if (row.id === 'space-peer-auth') return { id: row.id, name: row.name }
      // This bundle also verifies owner prompts, which needs the Web profile's Session prompt Remote.
      if (row.id === 'autonomy') return { id: row.id, name: row.name }
      if (row.id !== 'resident') return row
      // This bundle also requires the budget and Workforce gates that org-profile does not mount.
      const { requireBudgetAdmission: _budget, requireWorkforceAdmission: _workforce, ...config } = row.config as object & {
        requireBudgetAdmission?: unknown
        requireWorkforceAdmission?: unknown
      }
      return { ...row, config }
    })
    expect(shared).toEqual(residentStack)
    expect(row('autonomy').config).toEqual({ verifyHumanPrompts: true })
    expect(evaluate(row('space-peer-auth').config, {})).toEqual({ localOwner: { spaceId: undefined, bindOrganization: true, waitForOrganizationPages: true } })
  })

  it('lists services after the services they inject and pages after the Host services they read', () => {
    const ids = rows.map(entry => entry.id)
    const before = (first: string, second: string): void => expect(ids.indexOf(first)).toBeLessThan(ids.indexOf(second))
    before('human-inbox', 'org')
    before('resident', 'duty')
    before('org', 'task-market')
    before('agent-bus', 'task-market')
    before('agent-bus', 'space-chat')
    before('duty', 'rituals')
    before('duty', 'automations')
    before('workforce', 'tool-workforce')
    before('agent-bus', 'tool-agent-bus')
    before('space-peer-auth', 'client-ui-home-inbox')
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('holds A2A until Workforce can decide which residents it may serve', () => {
    expect(row('a2a').inject).toEqual(['workforceAdmission'])
    expect(row('a2a').config).toMatchObject({ requireWorkforceAdmission: true })
  })

  it('mounts every organization page, binding Goals and Dashboards to the local or configured Space', () => {
    const pages = rows.filter(entry => entry.id.startsWith('client-ui-')).map(entry => entry.id)
    expect(pages).toEqual([
      'client-ui-knowledge', 'client-ui-home-inbox', 'client-ui-space-views', 'client-ui-org', 'client-ui-resident',
      'client-ui-space-chat', 'client-ui-goals-dashboards',
    ])
    expect(row('command-palette').name).toBe('@moonweaveai/dsh-experimental-client-ui-command-palette')
    expect(evaluate(row('client-ui-goals-dashboards').config, {})).toMatchObject({ spaceId: '$local' })
    expect(evaluate(row('client-ui-goals-dashboards').config, { DSH_ORG_SPACE_ID: 'space-1' })).toMatchObject({ spaceId: 'space-1' })
  })

  describe.each([
    ['without overrides', {} as Env, '$local', 'cantilune-official/deepseek-flash'],
    ['with both overrides', { DSH_ORG_OWNER_PRINCIPAL: 'alice', DSH_ORG_TRIAGE_MODEL: 'openai/gpt-mini' }, 'alice', 'openai/gpt-mini'],
    ['with blank overrides', { DSH_ORG_OWNER_PRINCIPAL: '', DSH_ORG_TRIAGE_MODEL: '' }, '$local', 'cantilune-official/deepseek-flash'],
  ])('resolved configuration %s', (_label, env, owner, triage) => {
    /** Resolve a row's config and name the validator input type it must satisfy. */
    const resolved = <Input>(_validator: (input: Input) => unknown, id: string): Input => evaluate(row(id).config ?? {}, env) as Input

    it('validates every configured row against its package schema', () => {
      expect(residentConfig(resolved(residentConfig, 'resident'))).toMatchObject({
        maxResidents: 24, requireToolPolicy: true, requireBudgetAdmission: true, requireWorkforceAdmission: true,
      })
      expect(orgConfig(resolved(orgConfig, 'org'))).toEqual({ ownerPrincipal: owner })
      expect(workforceConfig(resolved(workforceConfig, 'workforce')))
        .toMatchObject({ ownerPrincipal: owner, maxHiresPerWeek: 2, maxHeadcountPerCircle: 12 })
      expect(workforceConfig(resolved(workforceConfig, 'workforce')).assembly).toMatchObject({ spaceId: '$local' })
      expect(workforceConfig(resolved(workforceConfig, 'workforce')).offboarding)
        .toEqual({ spaceId: '$local', factPageSize: 100 })
      expect(ritualsConfig(resolved(ritualsConfig, 'rituals'))).toMatchObject({ ownerPrincipal: owner, defaultTimeZone: 'UTC' })
      expect(dutyConfig(resolved(dutyConfig, 'duty'))).toMatchObject({ triageModel: triage })
      expect(budgetConfig(resolved(budgetConfig, 'budget'))).toEqual({
        breakerWindowMinutes: 15, residentBackfill: { dailyCostLimitUsd: 5, monthlyDays: 30, breakerDailyFraction: 0.5 },
      })
      expect(agentBusConfig(resolved(agentBusConfig, 'agent-bus')))
        .toEqual({ maxHop: 6, perThreadTokenBudget: 200_000, perPairMessagesPerHour: 30 })
    })

    it('keeps autonomy conservative', () => {
      expect(dutyConfig(resolved(dutyConfig, 'duty'))).toMatchObject({
        heartbeatMinutes: 60, globalDailyActivationCap: 100, maxConcurrentThreads: 2, digestOnlyDays: 14,
      })
      expect(automationsConfig(resolved(automationsConfig, 'automations')).httpAllowedHosts).toEqual([])
      expect(a2aConfig(resolved(a2aConfig, 'a2a'))).toMatchObject({ residents: [], callers: [], peers: [] })
      expect(a2aConfig(resolved(a2aConfig, 'a2a')).server).toBeUndefined()
    })
  })

  it('rejects a blank owner principal the way the plugins do', () => {
    expect(() => orgConfig({ ownerPrincipal: '' })).toThrow()
    expect(() => dutyConfig({ triageModel: ' ' })).toThrow()
  })

  it('mounts the watchdog only when its credential variable is set', () => {
    const disabled = (env: Env): unknown => evaluate(row('watchdog').disabled, env)
    expect(disabled({})).toBe(true)
    expect(disabled({ DSH_WATCHDOG_TOKEN: '' })).toBe(true)
    expect(disabled({ DSH_WATCHDOG_TOKEN: 'a'.repeat(64) })).toBe(false)
    expect(row('watchdog').config).toBeUndefined()
  })
})
