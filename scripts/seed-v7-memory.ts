/**
 * Demo OrsusMem records: facts with their version chains, a disputed claim, a forget receipt, summaries,
 * learned procedures and source episodes.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import {
  ResidentId,
  resolveCanonicalMemoryScopes,
  type FactId,
  type MemoryKind,
  type MemoryScopeLayer,
} from '@moonweaveai/orsus-experimental-memory'
import { EmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { OrsusMemoryEnginePlugin, orsusScopeToNamespace } from '@moonweaveai/orsus-experimental-memory-pipeline'
import type { SessionId } from '@moonweaveai/orsus-session'

/** Where the records go and who they belong to. */
export interface SeedMemoryInput {
  /** Orsus home that receives `memory/agent-memory.sqlite`. */
  readonly home: string
  readonly owner: string
  readonly spaceId: string
  /** The login-timeout Session. */
  readonly loginSession: SessionId
  /** The Q4 report Session. */
  readonly reportSession: SessionId
}

/** Records keep the Lab's wall-clock time in the demo zone, so a reader in that zone sees the Lab's dates. */
const at = (wallClock: string): Date => new Date(`${wallClock}:00+08:00`)

/**
 * Run one write as if it happened at `when`, so its recorded time matches the story rather than the seed run.
 * @param when - recorded time.
 * @param write - the write.
 * @returns the write's result.
 */
async function recordedAt<T>(when: Date, write: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date
  const instant = when.getTime()
  class RecordedDate extends RealDate {
    constructor(value: number | string | Date = instant) { super(value) }
    static override now(): number { return instant }
  }
  Object.assign(globalThis, { Date: RecordedDate })
  try {
    return await write()
  } finally {
    Object.assign(globalThis, { Date: RealDate })
  }
}

interface SeedFact {
  readonly key: string
  readonly layer: MemoryScopeLayer
  readonly kind: MemoryKind
  readonly statement: string
  readonly entity: string
  readonly predicate: string
  readonly validFrom: string
  readonly recorded: string
  readonly source: string
  readonly sourceLabel: string
  readonly replaces?: string
  readonly pinned?: true
}

/**
 * Write the demo memory records.
 * @param input - target home, people and Sessions.
 * @returns how many facts are current.
 */
export async function seedV7Memory(input: SeedMemoryInput): Promise<number> {
  const path = join(input.home, 'memory', 'agent-memory.sqlite')
  await mkdir(join(input.home, 'memory'), { recursive: true })
  const ledger = ResidentId('ledger')
  const atlas = ResidentId('atlas')
  const scopesFor = (resident: ResidentId) => resolveCanonicalMemoryScopes({
    principalId: input.owner,
    spaceId: input.spaceId,
    projectId: input.spaceId,
    residentId: resident,
    sessionId: input.loginSession,
  }).writeScopes
  const scopes = scopesFor(ledger)
  const login = input.loginSession
  const report = input.reportSession

  // Listed oldest version first; `replaces` names an earlier key.
  const facts: readonly SeedFact[] = [
    { key: 'launch-v1', layer: 'space', kind: 'fact', statement: 'Acme v2.0 is targeted for mid-November 2026.', entity: 'Acme v2.0', predicate: 'launch_date', validFrom: '2026-10-01T10:00', recorded: '2026-10-02T09:00', source: 'page:roadmap', sourceLabel: 'Product roadmap' },
    { key: 'launch-v2', layer: 'space', kind: 'fact', statement: 'Acme v2.0 launch is confirmed for November 24, 2026.', entity: 'Acme v2.0', predicate: 'launch_date', validFrom: '2026-11-05T14:00', recorded: '2026-11-06T08:30', source: 'comms:launch', sourceLabel: 'Release discussion', replaces: 'launch-v1' },
    { key: 'launch', layer: 'space', kind: 'fact', statement: 'Acme v2.0 launches on December 3, 2026 after login timeout regression tests pass.', entity: 'Acme v2.0', predicate: 'launch_date', validFrom: '2026-11-28T16:00', recorded: '2026-11-28T16:04', source: 'page:q4', sourceLabel: 'Q4 launch plan', replaces: 'launch-v2', pinned: true },
    { key: 'mail', layer: 'global', kind: 'preference', statement: 'Prefers Apple Mail for sending updates and decks, with Sam on CC when emailing Yuki.', entity: 'Chika Komari', predicate: 'preferred_mail_client', validFrom: '2026-10-14T09:10', recorded: '2026-10-14T09:12', source: 'cu-screen-01', sourceLabel: 'Send quarterly report', pinned: true },
    { key: 'login-v1', layer: 'project', kind: 'fact', statement: 'login() in auth/client.ts uses a fixed 8-second AbortController timeout.', entity: 'auth/client.ts', predicate: 'login_timeout', validFrom: '2026-09-12T08:00', recorded: '2026-09-12T08:05', source: 'page:regression', sourceLabel: 'Login timeout regression' },
    { key: 'login', layer: 'project', kind: 'fact', statement: 'login() in auth/client.ts uses a ~14 s total retry budget covering TLS handshake and 3 retries.', entity: 'auth/client.ts', predicate: 'login_timeout', validFrom: '2026-12-02T10:21', recorded: '2026-12-02T10:22', source: login, sourceLabel: 'Fix login timeout', replaces: 'login-v1' },
    { key: 'keynote', layer: 'agent', kind: 'preference', statement: 'Keynote decks export as PDF with default image quality into ~/Documents/Q4.', entity: 'Keynote Workflow', predicate: 'export_defaults', validFrom: '2026-11-29T15:30', recorded: '2026-11-29T15:31', source: 'settings-cu', sourceLabel: 'Computer use preferences' },
    { key: 'vendor', layer: 'project', kind: 'fact', statement: 'Vendor 1042 has 12 active seats; 3 seats have been unused for 90 days.', entity: 'Vendor 1042', predicate: 'seat_utilization', validFrom: '2026-11-20T09:00', recorded: '2026-11-20T09:05', source: report, sourceLabel: 'Tidy Q4 report' },
    { key: 'freeze', layer: 'project', kind: 'fact', statement: 'Production deploys freeze at 18:00 UTC the evening before launch.', entity: 'v2.0 Launch', predicate: 'freeze_window', validFrom: '2026-11-10T10:00', recorded: '2026-11-10T10:05', source: 'page:runbook', sourceLabel: 'Release runbook' },
    { key: 'staging', layer: 'project', kind: 'fact', statement: 'Staging uses a temporary SQLite snapshot reset nightly at 03:00 UTC.', entity: 'Staging DB', predicate: 'reset_schedule', validFrom: '2026-10-20T14:00', recorded: '2026-10-20T14:02', source: 'page:ops', sourceLabel: 'Staging maintenance' },
    { key: 'expense', layer: 'agent', kind: 'fact', statement: 'Expenses and vendor invoices above $200 require Mira’s approval before Ledger processes them.', entity: 'Acme Finance', predicate: 'approval_threshold', validFrom: '2026-09-18T11:00', recorded: '2026-09-18T11:02', source: 'page:expenses', sourceLabel: 'Expense approvals' },
  ]

  const ids = new Map<string, FactId>()
  const context = new Context()
  try {
    await context.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path,
      legacySqlitePath: join(input.home, 'memory', 'no-legacy.sqlite'),
      localModelDir: join(input.home, 'models', 'memory'),
    })
    const memory = context.get('memory')
    const engine = context.get('memoryEngine')
    if (memory === undefined || engine === undefined) throw new Error('seed-v7-memory: the memory engine did not start')
    for (const [index, fact] of facts.entries()) {
      const replaces = fact.replaces === undefined ? undefined : ids.get(fact.replaces)
      const id = await recordedAt(at(fact.recorded), () => memory.remember({
        resident: ledger,
        scope: scopes[fact.layer],
        kind: fact.kind,
        statement: fact.statement,
        entities: [fact.entity],
        entity: fact.entity,
        predicate: fact.predicate,
        validFrom: at(fact.validFrom),
        source: { session: fact.source as SessionId, seq: index + 1 },
        trust: 'verified',
        pinned: fact.pinned === true,
        metadata: { refLabel: fact.sourceLabel },
        // Only statements still in force link their source into the entity graph.
        ...(facts.some(later => later.replaces === fact.key)
          ? {}
          : { relations: [{ sourceEntity: fact.entity, relation: fact.predicate.replaceAll('_', ' '), targetEntity: fact.sourceLabel }] }),
        ...(replaces === undefined ? {} : { supersedes: replaces }),
      }))
      ids.set(fact.key, id)
      // The staging fact is kept but no longer recalled.
      if (fact.key === 'staging') await memory.pauseFact(ledger, id, true, undefined, [scopes[fact.layer]])
    }

    // A later message disagrees with the expense rule; it waits for a person's decision.
    await recordedAt(at('2026-12-01T17:18'), () => memory.remember({
      resident: ledger,
      scope: scopes.agent,
      kind: 'fact',
      statement: 'Recurring software invoices up to $500 can be filed by Ledger without escalating to Mira.',
      entities: ['Acme Finance'],
      entity: 'Acme Finance',
      predicate: 'approval_threshold',
      validFrom: at('2026-12-01T17:15'),
      source: { session: 'comms:finance' as SessionId, seq: 44 },
      trust: 'verified',
      metadata: { refLabel: 'Finance discussion' },
    }))

    // One memory was forgotten, so its receipt is on record.
    const forgotten = await recordedAt(at('2026-08-20T10:00'), () => memory.remember({
      resident: ledger,
      scope: scopes.global,
      kind: 'fact',
      statement: 'Old office guest Wi-Fi SSID was Acme-Guest-3F (retired August 2026).',
      entities: ['Office Wi-Fi'],
      entity: 'Office Wi-Fi',
      predicate: 'guest_network',
      validFrom: at('2026-08-20T10:00'),
      source: { session: 'page:office' as SessionId, seq: 1 },
      trust: 'verified',
    }))
    await recordedAt(at('2026-12-01T18:42'), () => engine.forgetWithClosure(ledger, { factIds: [forgotten], scope: scopes.global }))

    for (const [index, fact] of facts.filter(item => !item.key.includes('-v')).entries()) {
      await recordedAt(at(fact.recorded), () => memory.recordEpisode({
        resident: ledger,
        scope: scopes[fact.layer],
        session: fact.source as SessionId,
        fromSeq: index + 1,
        toSeq: index + 1,
        summary: fact.statement,
        commitments: [],
        trust: 'verified',
      }))
    }
  } finally {
    await context.fiber.dispose()
  }

  const storage = new EmbeddedMemoryStorage({ dbPath: path })
  try {
    const summaries = [
      ['profile', 'scope_profile', 'global', 4, false, '2026-12-02T09:40', ['mail'], 'Chika’s working preferences', 'Prefers Apple Mail for outbound updates with Yuki and Sam on CC for executive decks; exports Keynote slides as PDF with default quality into ~/Documents/Q4; keeps status summaries to three bullets.'],
      ['entity', 'entity:acme-finance', 'agent', 3, true, '2026-12-01T17:20', ['expense', 'vendor'], 'Acme Finance & Vendors', 'Mira owns finance approvals; September policy requires escalation above $200 (a newer $500 recurring-tool threshold is awaiting review). Vendor 1042 has 3 of 12 seats unused for 90 days.'],
      ['topic', 'topic:auth-retry-budget', 'project', 2, false, '2026-12-02T10:25', ['login', 'staging'], 'Auth Retry Budget & Login Timeout', 'login() in auth/client.ts moved from a fixed 8 s timeout to a ~14 s total budget covering TLS handshake and 3 retries; Atlas owns regression verification while staging resets nightly at 03:00 UTC.'],
      ['timeline', 'scope_timeline', 'space', 5, false, '2026-12-02T08:15', ['launch', 'freeze'], 'Q4 Launch Schedule', 'Targeted mid-November in October → confirmed November 24 on Nov 5 → moved to December 3 on Nov 28 so slow-network login tests finish; production deploy freeze begins at 18:00 UTC the evening before.'],
      ['environment', 'env:macos-desktop', 'agent', 2, false, '2026-12-01T16:50', ['keynote'], 'macOS Desktop & Apps', 'Runs on macOS 15.2 (arm64, 2× Retina) with Keynote 14.3 and Apple Mail 16.0; browser tasks use a separate profile and pause at password fields for human sign-in.'],
    ] as const
    for (const [kind, key, layer, version, dirty, updated, sources, title, content] of summaries) {
      await storage.upsertMentalModel({
        model_id: `mm_${kind}`,
        tenant_id: 'default',
        namespace: orsusScopeToNamespace(scopes[layer]),
        model_key: key,
        model_kind: kind,
        title,
        content,
        source_fact_ids: sources.flatMap(source => ids.get(source) ?? []),
        source_memcell_ids: [],
        source_observation_ids: [],
        version,
        dirty,
        content_hash: createHash('sha256').update(content).digest('hex'),
        embedding_space_id: 'none',
        updated_at: at(updated).toISOString(),
      })
    }

    const procedures = [
      {
        scope: scopes.agent,
        goal: 'Export Q4 deck from Keynote and email to Yuki',
        environment: 'macOS 15.2 (arm64) · Keynote 14.3 + Apple Mail 16.0 · 2× Retina (1440×900)',
        preconditions: ['Keynote deck is open and saved', 'Apple Mail is signed in to chika@acme.dev', 'Screen Recording and Accessibility are allowed'],
        steps: ['Open File › Export To › PDF… in Keynote', 'Keep default image quality and save into ~/Documents/Q4', 'Compose a new email in Apple Mail to Yuki, cc Sam', 'Attach the exported PDF and stop for review before clicking Send'],
        postconditions: ['Non-empty PDF exists in ~/Documents/Q4', 'Draft holds the PDF attachment and pauses for your confirmation before Send'],
        failureSignals: ['Export sheet prompts to overwrite an existing file', 'Apple Mail compose window fails to focus'],
        recovery: ['Append today’s date suffix to the filename before exporting', 'Bring Apple Mail to front from the Dock before attaching'],
        status: 'candidate',
        runs: 3,
        failures: 0,
        created: '2026-12-01T16:46',
      },
      {
        scope: scopes.agent,
        goal: 'Submit time-off request in Acme People browser tab',
        environment: 'macOS 15.2 (arm64) · Orsus Browser (Chromium 132) · 2× Retina (1280×800)',
        preconditions: ['Separate browser profile is enabled', 'Human signs in manually at any password prompt'],
        steps: ['Navigate to people.acme.co/leave', 'Pause at the password field for sign-in and wait for hand-back', 'Select the requested dates and leave type', 'Pause for confirmation before clicking Submit'],
        postconditions: ['Confirmation banner appears with the leave reference number'],
        failureSignals: ['SSO session expires before submission'],
        recovery: ['Stop and ask you to sign in again in the tab'],
        status: 'sandbox_validated',
        runs: 2,
        failures: 1,
        created: '2026-11-30T11:22',
      },
      {
        scope: scopesFor(atlas).agent,
        goal: 'Run auth login regression suite under slow-network throttling',
        environment: 'macOS 15.2 (arm64) · Node 22.19 + pnpm 10 · ~/acme/web',
        preconditions: ['Workspace is at ~/acme/web with dependencies installed'],
        steps: ['Run pnpm test --filter auth to capture baseline', 'Verify handshake plus retry total budget in login()', 'Run coverage suite and summarize changed files'],
        postconditions: ['All 18 auth tests pass with no unhandled aborts'],
        failureSignals: ['Test aborts around 5 s with AbortError'],
        recovery: ['Inspect retry backoff constants against total budget'],
        status: 'in_use',
        runs: 6,
        failures: 0,
        created: '2026-11-18T09:10',
      },
    ] as const
    for (const [index, procedure] of procedures.entries()) {
      // Newest first in the store's order.
      const created = at(procedure.created).toISOString()
      await storage.saveProcedure({
        procedure_id: `proc_${index + 1}_${randomUUID().slice(0, 8)}`,
        revision: 1,
        tenant_id: 'default',
        namespace: orsusScopeToNamespace(procedure.scope),
        goal_type: procedure.goal,
        preconditions: procedure.preconditions,
        environment_fingerprint: procedure.environment,
        tool_contract: {},
        steps: procedure.steps,
        postconditions: procedure.postconditions,
        failure_signals: procedure.failureSignals,
        recovery: procedure.recovery,
        support_runs: Array.from({ length: procedure.runs }, (_, run) => `run-${index}-${run}`),
        counterexamples: Array.from({ length: procedure.failures }, (_, run) => `failed-${index}-${run}`),
        validation_status: procedure.status,
        validated_by_principal_id: procedure.status === 'candidate' ? null : input.owner,
        cost_estimate: { estimated_tokens: 0, estimated_ms: 0, source: 'demo' },
        policy_requirements: [],
        retention_status: 'active',
        created_at: created,
        updated_at: created,
      })
    }
  } finally {
    storage.close()
  }
  return facts.filter(fact => !fact.key.includes('-v')).length
}
