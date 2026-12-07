import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Session, SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import {
  CapabilityCatalog, CapabilityInstallations, type CapabilityEntry, type CapabilityInstaller, type CapabilityInstalledData,
  type InstallApproval,
  type InstallHost, type InstallPlan, type InstallSettings,
} from '../src/index.ts'
import { capabilityEntryId } from '../src/index.ts'
import { planDigest } from '../src/plan-digest.ts'
import { entry, RANKING } from './support.ts'

export const NOW = new Date('2026-12-04T10:00:00.000Z')
let counter = 0

/** An Agent stand-in over a real Session and a real Context. */
export function fakeAgent(ctx: Context = new Context()): { agent: Agent; events: SessionEvent[] } {
  const session = Session.create(SessionId(`capability-agent-${++counter}`))
  const events: SessionEvent[] = []
  const append = session.append.bind(session)
  const wrapped: Partial<Session> = {
    id: session.id,
    header: session.header,
    append: ((type: Parameters<Session['append']>[0], data: Parameters<Session['append']>[1]) => {
      const event = append(type, data)
      events.push(event)
      return event
    }),
  }
  const agent: Partial<Agent> = { id: session.id, session: wrapped as Session, ctx }
  return { agent: agent as Agent, events }
}

/** Record a human approval for this fixture's plan. */
export function approvePlan(plan: InstallPlan): InstallApproval {
  return { requestId: 'approval-1', approver: { kind: 'human', id: 'alice' }, planDigest: planDigest(plan) }
}

/** Commit the fixture plugin is pinned to. */
export const COMMIT = 'a'.repeat(40)

export const ENTRY: CapabilityEntry = entry('diagram-kit', {
  publisher: 'acme', version: '2.1.0', digest: `git:${COMMIT}`, permissions: ['effect:write', 'secrets'], network: ['api.diagram.test'],
  credentials: ['secret-store'], description: 'Render diagrams', costNotes: 'free tier',
})

/** Skill entry for suites that mount the real plugin, which owns the `plugin` installer. */
export const SKILL_ENTRY: CapabilityEntry = { ...ENTRY, kind: 'skill', id: capabilityEntryId('skill', ENTRY.name, ENTRY.version) }

export interface InstallFixture {
  readonly catalog: CapabilityCatalog
  readonly installs: CapabilityInstallations
  readonly audits: { data: CapabilityInstalledData; approval: InstallApproval }[]
  readonly clock: ReturnType<typeof createFakeClock>
}

/** Catalog holding `entries`, an install service over it, and a recording audit port. */
export async function installFixture(
  entries: CapabilityEntry[], settings: Partial<InstallSettings> = {}, host: Partial<InstallHost> = {},
): Promise<InstallFixture> {
  const clock = createFakeClock(NOW)
  const catalog = new CapabilityCatalog(clock, { ranking: RANKING, refreshIntervalMs: 3_600_000, sourceTimeoutMs: 30_000 })
  catalog.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries, rejected: [] }) })
  await catalog.refresh()
  const audits: InstallFixture['audits'] = []
  const installs = new CapabilityInstallations(
    catalog, { allowDeploymentScope: false, timeoutMs: 60_000, ...settings }, clock,
    {
      presetOf: () => 'standard', environmentOf: () => undefined,
      audit: (data, approval) => { audits.push({ data, approval }); return Promise.resolve() },
      ...host,
    },
  )
  return { catalog, installs, audits, clock }
}

/** Installer that records its calls and settles as scripted. */
export function scriptedInstaller(
  behavior: { kind?: CapabilityInstaller['kind']; install?: CapabilityInstaller['install']; preview?: CapabilityInstaller['preview'] } = {},
): CapabilityInstaller & { installed: InstallPlan['entry'][] } {
  const installed: InstallPlan['entry'][] = []
  return {
    kind: behavior.kind ?? 'plugin',
    installed,
    preview: behavior.preview ?? (() => ({ changes: ['Install diagram-kit@2.1.0.'] })),
    install: behavior.install ?? ((request) => {
      installed.push(request.entry)
      return Promise.resolve({ packageName: request.entry.name, version: request.entry.version })
    }),
  }
}
