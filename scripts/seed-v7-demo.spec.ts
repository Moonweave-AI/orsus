/** Tests for the unified Design Lab v7 demo seed script. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { seedV7Demo } from './seed-v7-demo.ts'

/** Read every table of one SQLite storage unit (`u_<unit>_<table>`) into JSON-like form. */
/** Read one storage unit's tables; `T` names the parsed JSON row types the caller expects. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T types untyped JSON rows for the caller's assertions.
function readSqliteUnit<T extends object>(db: DatabaseSync, unit: string): { raw: string; tables: T } {
  const prefix = `u_${unit}_`
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, length(?)) = ? ORDER BY name")
    .all(prefix, prefix) as { name: string }[]
  const tables: Record<string, Record<string, unknown>> = {}
  for (const { name } of names) {
    const logical = name.slice(prefix.length)
    const rows = db.prepare(`SELECT key, value FROM "${name}"`).all() as { key: string; value: string }[]
    const scopeIds = new Set<string>()
    const entries: [string, unknown][] = rows.map((row) => {
      const parsed: unknown = JSON.parse(row.value)
      const sep = row.key.indexOf('\0')
      if (sep >= 0) {
        scopeIds.add(row.key.slice(0, sep))
        return [row.key.slice(sep + 1), parsed]
      }
      return [row.key, parsed]
    })
    if (scopeIds.size > 1) {
      throw new Error(`readSqliteUnit(${unit}.${logical}): expected at most one Space scope, got ${[...scopeIds].join(', ')}`)
    }
    tables[logical] = Object.fromEntries(entries)
  }
  return { raw: JSON.stringify({ tables }), tables: tables as T }
}

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('seed-v7-demo', () => {
  it('refuses to seed the default ~/.orsus home', async () => {
    await expect(seedV7Demo(join(homedir(), '.orsus'), 'demo-password-only')).rejects.toThrow(/refusing to seed/)
  })

  it('seeds unified v7 demo entities, durable JSONL sessions, and Desktop/Web profiles into an isolated home', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-seed-v7-'))
    dirs.push(dir)
    const summary = await seedV7Demo(dir, 'demo-password-only', undefined, Date.UTC(2026, 10, 30))
    expect(summary.people).toBeGreaterThanOrEqual(14)
    expect(summary.teams).toBe(3)
    expect(summary.roles).toBe(8)
    expect(summary.workActions).toBeGreaterThan(20)
    expect(summary.docs).toBeGreaterThan(10)
    expect(summary.files).toBeGreaterThanOrEqual(11)
    expect(summary.conversations).toBeGreaterThan(8)
    expect(summary.goals).toBe(5)
    expect(summary.sessions).toBe(6)
    expect(summary.inboxItems).toBe(13)
    expect(summary.memories).toBe(8)

    const memDbPath = join(dir, 'memory', 'agent-memory.sqlite')
    expect(existsSync(memDbPath)).toBe(true)
    const memDb = new DatabaseSync(memDbPath, { readOnly: true })
    try {
      const countRow = memDb.prepare('SELECT count(*) AS cnt FROM fact_versions').get() as { cnt: number }
      expect(countRow.cnt).toBeGreaterThanOrEqual(5)
    } finally {
      memDb.close()
    }

    const desktopManifest = JSON.parse(readFileSync(join(dir, 'profiles', 'desktop', 'package.json'), 'utf8')) as {
      orsus: { profile: { bundles: string[] } }
    }
    expect(desktopManifest.orsus.profile.bundles).toContain('@moonweaveai/orsus-experimental-org-system-profile')
    expect(existsSync(join(dir, 'profiles', 'web', 'package.json'))).toBe(true)

    const patch = readFileSync(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('welcomeNoticeVersion: "2026-12-27.1"')
    expect(patch).toContain('credentialOnboarding: false')

    const db = new DatabaseSync(join(dir, 'storages', 'orsus.sqlite'), { readOnly: true })
    try {
      // Work storage: rewritten human principals, 5th design label, rich CAN-142/CAN-130/CAN-151, views, schedules, automations
      const workJson = readSqliteUnit<{
        project: Record<string, { lead: string; members: string[]; health: string; hue: string }>
        task: Record<string, { assignee: string | null; blocked?: boolean; recurring?: boolean; subs?: unknown[]; blockedBy?: string[] }>
        block: Record<string, { who: string | null; task?: string; state?: string }>
      }>(db, 'workspace_work')
      const workRaw = workJson.raw
      expect(workRaw).toContain('v-bugs')
      expect(workRaw).toContain('run-b2')
      // Schedules, automations, and their run history persist via the real `automations` SQLite domain.
      const automationRuleRaw = readSqliteUnit(db, 'automation_rule').raw
      const automationRunRaw = readSqliteUnit(db, 'automation_run').raw
      expect(automationRuleRaw).toContain('Scout weekly competitor digest')
      expect(automationRuleRaw).toContain('Ledger monthly income report')
      expect(automationRuleRaw).toContain('Atlas daily CI check')
      expect(automationRuleRaw).toContain('Relay sorts customer mail')
      expect(automationRuleRaw).toContain('Run tests when a PR asks for review')
      expect(automationRunRaw).toContain('manual')
      expect(workJson.tables.project['launch']?.lead).not.toBe('chika')
      expect(workJson.tables.project['launch']?.members).not.toContain('chika')
      expect(workJson.tables.project['launch']?.health).toBe('risk')
      expect(workJson.tables.task['CAN-150']?.assignee).not.toBe('yuki')
      expect(workJson.tables.task['CAN-130']?.blocked).toBe(true)
      expect(workJson.tables.task['CAN-151']?.recurring).toBe(true)
      expect(workJson.tables.task['CAN-142']?.subs).toHaveLength(5)
      expect(workJson.tables.task['CAN-145']?.blockedBy).toEqual(['CAN-142'])
      expect(workJson.tables.block['b1']?.who).not.toBe('chika')
      expect(workJson.tables.block['b2']?.task).toBe('CAN-142')
      expect(workJson.tables.block['b2']?.state).toBe('running')

      // People storage: credentials, profiles, autonomy, retired agents
      const peopleJson = readSqliteUnit<{ profile: Record<string, { autonomy?: string }> }>(db, 'workspace_people')
      const peopleRaw = peopleJson.raw
      expect(peopleRaw).toContain('GitHub token')
      expect(peopleRaw).toContain('Slack OAuth')
      expect(peopleRaw).toContain('Spare API key')
      expect(peopleRaw).toContain('chika@acme.co')
      expect(peopleRaw).toContain('jo@acme.co')
      expect(peopleJson.tables.profile['scout']?.autonomy).toBe('full')

      // Knowledge storage: doc_meta, comments, attachment, tabs, empty logs dir without .keep dotfiles
      const knowledgeRaw = readSqliteUnit(db, 'workspace_knowledge').raw
      expect(knowledgeRaw).toContain('trace.har')
      // The plan page is linked to the stored goal itself, and the goal's values form a course over the weeks.
      const goals = readSqliteUnit<{
        objectives: Record<string, { id: string; title: string }>
        key_results: Record<string, { title: string; history: { at: string; value: number }[] }>
      }>(db, 'objective').tables
      const shipGoal = Object.values(goals.objectives).find(goal => goal.title === 'Ship Orsus 2.0')
      expect(shipGoal).toBeDefined()
      expect(knowledgeRaw).toContain(shipGoal!.id)
      const reconciled = Object.values(goals.key_results).find(result => result.title === 'Accounts reconciled')
      expect(reconciled?.history.map(point => point.value)).toEqual(expect.arrayContaining([2, 4, 7, 9]))
      expect(existsSync(join(dir, 'demo-workspace', 'logs'))).toBe(true)
      expect(existsSync(join(dir, 'demo-workspace', 'logs', '.keep'))).toBe(false)
      expect(existsSync(join(dir, 'demo-workspace', 'archive', '.keep'))).toBe(false)

      // The Lab's Inbox lists 8 Priority and 2 Other items; the three computer approvals stay open but snoozed.
      const inbox = readSqliteUnit<{ items: Record<string, { state: string; snoozedFor?: unknown[] }> }>(db, 'inbox_item')
      const open = Object.values(inbox.tables.items).filter(item => item.state === 'open')
      expect(open.filter(item => (item.snoozedFor?.length ?? 0) === 0)).toHaveLength(10)

      // Real durable JSONL sessions exist on disk
      expect(existsSync(join(dir, 'sessions'))).toBe(true)
      const commsRaw = readSqliteUnit(db, 'workspace_comms').raw
      expect(commsRaw).toContain('product-s1')
      expect(commsRaw).toContain('product-s2')
      expect(commsRaw).toContain('product-s3')
      expect(commsRaw).toContain('product-cu-vm')
      expect(commsRaw).toContain('Read repository status and diffs')
      const rounds = readSqliteUnit<{ round?: Record<string, { agents: { phase: string }[] }> }>(db, 'workspace_comms').tables.round
      const phases = Object.values(rounds ?? {}).flatMap(round => round.agents.map(agent => agent.phase))
      expect(phases.length).toBeGreaterThan(0)
      expect(phases.filter(phase => phase !== 'done')).toEqual([])
    } finally {
      db.close()
    }
  }, 90_000)
})
