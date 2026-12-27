/**
 * Host owner of the `home` workspace kind. It composes one read-only aggregate per member from the services that own the
 * data and registers the few actions Home performs. Inbox decisions, Space tasks, calendar blocks, and runs are read
 * through thin adapters until the areas that own those kinds serve them from the workspace domain.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/domain
 */

import { Context } from '@moonweaveai/cordis'
import { INBOX_ACTIVITY_VERBS, InboxItemId, type HumanInboxItem, type InboxRiskMode, type MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type { MemberPreferences } from '@moonweaveai/orsus-member-preferences'
import { pageMutationRevision, SpaceStateError, type SpaceSnapshot } from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionInvalid, type ActionPlan, type ApplyOutcome, type EntityFilter, type EntityPage,
  type EntitySummary, type SemanticField, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { HomeChecklistDomain } from './storage.ts'
import { presenceReportAction } from './presence-action.ts'
import { AggregateAnnouncer, AggregateRevisions } from '../member-aggregate.ts'
import {
  CAPTURE_TITLE_MAX, HOME_ACTIONS, HOME_KIND, HOME_HIDDEN_DEFAULT, HOME_SECTION_IDS, REMIND_LATER_MS,
  type HomeAgendaRow, type HomeAwayRow, type HomeChoices, type HomeFields, type HomeNeed, type HomeNeedQuestion, type HomeNeedRequest,
  type HomeNeedText, type HomeNeedActivity, type HomeNeedWording,
  type HomeRisk, type HomeSectionName, type HomeStep, type HomeWho, type HomeWorksAloneRow } from './entity.ts'
import { isListed, requestOf, tabOf } from '../inbox/priority.ts'
import { memberActions, memberReads } from '../member-domain.ts'

/** Tunables of the Home aggregate and the capture target. */
export interface HomeDomainConfig {
  /** Most requests listed in `needs`; `needsCount` still counts all. */
  readonly awaitingLimit: number
  /** Most open tasks listed in `later`. */
  readonly dueTaskLimit: number
  /** Most runs listed in `away`. */
  readonly awayRunLimit: number
  /** Most inbox items read per member. */
  readonly inboxScanLimit: number
  /** Name of the reserved project that holds a capture without a project. */
  readonly inboxProjectTitle: string
}

/** Id string of the value a create action returned: the string itself, otherwise its JSON text. */
function createdId(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** How long a result of an agent that works on its own stays on Home. */
const WORKS_ALONE_SHOWN_MS = 86_400_000

/** The part of `ctx.heartbeat` Home reads. */
interface HeartbeatTicks {
  ticks(resident: ResidentId, range: { readonly since: Date }): readonly {
    readonly state: string
    readonly summary?: string | undefined
    readonly needsPerson?: boolean | undefined
    readonly sessionId?: string | undefined
  }[]
}

/** Services the Home kind reads. */
export const homeDomainInject = ['spaceRegistry', 'residents', 'humanInbox', 'workspaceDomain']

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Owner of the `home` workspace kind. */
    homeDomain: HomeDomain
  }
}

const DAY_MS = 86_400_000
const PAGE_SIZE = 100
const WORKSPACE_SCAN_LIMIT = 1000
const WATCHED_KINDS: ReadonlySet<string> = new Set(['task', 'project', 'block', 'run', 'inbox', 'person', 'connection'])
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code'])
const MEDIUM_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'apply_patch', 'web_fetch', 'web_search'])

interface ParsedPerson {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
  readonly status: string
  readonly role?: string
}

function asPersonMap(rows: readonly WorkspaceEntity[] | undefined): ReadonlyMap<string, ParsedPerson> | undefined {
  if (rows === undefined) return undefined
  const map = new Map<string, ParsedPerson>()
  for (const row of rows) {
    const { id: personId, name, kind, status, role } = row
    if (typeof personId !== 'string' || typeof name !== 'string' || (kind !== 'human' && kind !== 'agent') || typeof status !== 'string') continue
    map.set(personId, { id: personId, name, kind, status, ...(typeof role === 'string' ? { role } : {}) })
  }
  return map
}

/** Projected `inbox` workspace entity fields read by Home. */
export interface HomeInboxEntity {
  readonly id: string
  readonly activity?: HomeNeedActivity | undefined
  readonly request?: HomeNeedRequest | undefined
  readonly wording?: HomeNeedWording | undefined
  readonly kind: string
  readonly agent: string
  readonly title: string
  readonly consequence?: string | undefined
  readonly sandboxMode?: InboxRiskMode | undefined
  readonly body?: string | undefined
  readonly repeatable?: boolean | undefined
  readonly questions?: HomeNeedQuestion[] | undefined
  readonly status: string
  readonly at: number
  readonly later?: boolean | undefined
  readonly snoozedUntil?: number | undefined
  readonly risk?: { readonly level?: HomeRisk | undefined } | undefined
  readonly toolCall?: {
    readonly toolName?: string | undefined
    readonly sessionId?: string | undefined
    readonly freshApproval?: boolean | undefined
    readonly jobScoped?: boolean | undefined
  } | undefined
  readonly channelId?: string | undefined
  readonly section?: string | undefined
  readonly dismissed?: boolean | undefined
  readonly category?: string | undefined
  readonly basis?: string | undefined
  readonly task?: string | undefined
  readonly project?: string | undefined
  readonly calendar?: string | undefined
  readonly goal?: string | undefined
  readonly targetHref?: string | undefined
}

/** Longest text shown on Home for one request. */
const NEED_TEXT_CHARS = 280

/** Read one stored sentence key with its values; `max` shortens long values. */
function asText(part: unknown, max?: number): HomeNeedText | undefined {
  if (part === null || typeof part !== 'object' || !('key' in part) || typeof part.key !== 'string') return undefined
  if (!('params' in part) || part.params === null || typeof part.params !== 'object') return { key: part.key }
  const params: Record<string, string | number | boolean> = {}
  for (const [name, value] of Object.entries(part.params) as [string, unknown][]) {
    if (typeof value === 'string') params[name] = max === undefined ? value : value.slice(0, max)
    else if (typeof value === 'number' || typeof value === 'boolean') params[name] = value
  }
  return { key: part.key, params }
}

/** Read the workspace request from an inbox entity field. */
function asRequest(value: unknown): HomeNeedRequest | undefined {
  if (value === null || typeof value !== 'object' || !('action' in value) || typeof value.action !== 'string') return undefined
  const text = asText('text' in value ? value.text : undefined)
  if (text === undefined) return undefined
  const consequence = asText('consequence' in value ? value.consequence : undefined)
  return { action: value.action, text, ...consequence === undefined ? {} : { consequence } }
}

/** Read the title and body that Orsus wrote; the plain approval of a tool call has them in its text only. */
function asWording(value: unknown, title: string, body: unknown, tool: string | undefined): HomeNeedWording | undefined {
  if (tool !== undefined && title === `Approve ${tool}`) {
    const params = { tool }
    return {
      title: { key: 'tool.approve', params },
      ...body === `Tool '${tool}' needs approval.` ? { body: { key: 'tool.approve.body', params } } : {},
    }
  }
  if (value === null || typeof value !== 'object') return undefined
  const named = asText('title' in value ? value.title : undefined, NEED_TEXT_CHARS)
  if (named === undefined) return undefined
  const text = asText('body' in value ? value.body : undefined, NEED_TEXT_CHARS)
  return { title: named, ...text === undefined ? {} : { body: text } }
}

/** Read the structured content of a host notice from an inbox entity field. */
function asActivity(value: unknown): HomeNeedActivity | undefined {
  if (value === null || typeof value !== 'object' || !('verb' in value) || !('actor' in value) || !('title' in value)) return undefined
  const verb = INBOX_ACTIVITY_VERBS.find(known => known === value.verb)
  const { actor, title } = value
  if (verb === undefined || typeof actor !== 'string' || typeof title !== 'string') return undefined
  return { verb, actor, title }
}

function asQuestions(value: unknown): HomeNeedQuestion[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const out: HomeNeedQuestion[] = []
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object') continue
    const { id, question, options, multiSelect } = raw as { id?: unknown; question?: unknown; options?: unknown; multiSelect?: unknown }
    if (typeof id !== 'string' || typeof question !== 'string') continue
    const parsedOptions: { readonly label: string }[] = []
    if (Array.isArray(options)) {
      for (const opt of options as readonly unknown[]) {
        if (opt !== null && typeof opt === 'object' && 'label' in opt) {
          const label = (opt as { readonly label?: unknown }).label
          if (typeof label === 'string' && label.trim() !== '') parsedOptions.push({ label: label.trim() })
        }
      }
    }
    out.push({ id, question, options: parsedOptions, ...multiSelect === true ? { multiSelect } : {} })
  }
  return out.length === 0 ? undefined : out
}

const RISK_MODES: Readonly<Record<InboxRiskMode, true>> = { 'read-only': true, 'workspace-write': true, 'danger-full-access': true }

function asRiskMode(value: unknown): InboxRiskMode | undefined {
  return typeof value === 'string' && Object.hasOwn(RISK_MODES, value) ? value as InboxRiskMode : undefined
}

function asInboxEntity(row: WorkspaceEntity): HomeInboxEntity | undefined {
  const {
    id, kind, agent, title, status, at, later, snoozedUntil, risk, toolCall,
    channelId, section, dismissed, category, basis, task, project, calendar, goal, targetHref,
    consequence, body, repeatable,
  } = row
  if (typeof id !== 'string' || typeof kind !== 'string' || typeof agent !== 'string'
    || typeof title !== 'string' || typeof status !== 'string' || typeof at !== 'number') return undefined
  const riskObj = risk !== null && typeof risk === 'object' && !Array.isArray(risk) ? risk : undefined
  const level = riskObj?.['level']
  const parsedRisk: { readonly level: HomeRisk } | undefined = level === 'low' || level === 'medium' || level === 'high' ? { level } : undefined
  const toolObj = toolCall !== null && typeof toolCall === 'object' && !Array.isArray(toolCall) ? toolCall : undefined
  const toolName = typeof toolObj?.['toolName'] === 'string' ? toolObj['toolName'] : undefined
  const sessionId = typeof toolObj?.['sessionId'] === 'string' && toolObj['sessionId'].trim() !== ''
    ? toolObj['sessionId'].trim()
    : undefined
  const freshApproval = typeof toolObj?.['freshApproval'] === 'boolean' ? toolObj['freshApproval'] : undefined
  const parsedToolCall = toolObj === undefined
    ? undefined
    : {
      ...(toolName === undefined ? {} : { toolName }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(freshApproval === undefined ? {} : { freshApproval }),
      ...(toolObj['jobScoped'] === true ? { jobScoped: true } : {}),
    }
  const parsedChannelId = typeof channelId === 'string' && channelId.trim() !== '' ? channelId.trim() : undefined
  const parsedSection = typeof section === 'string' && section.trim() !== '' ? section.trim() : undefined
  const parsedCategory = typeof category === 'string' && category.trim() !== '' ? category.trim() : undefined
  const parsedBasis = typeof basis === 'string' && basis.trim() !== '' ? basis.trim() : undefined
  const parsedTargetHref = typeof targetHref === 'string' && targetHref.trim() !== '' ? targetHref.trim() : undefined
  const activity = asActivity(row['activity'])
  const request: HomeNeedRequest | undefined = asRequest(row['request'])
    ?? (requestOf(title, undefined) === undefined ? undefined : { action: '', text: { key: '' } })
  const wording = asWording(row['wording'], title, body, toolName)
  const parsedConsequence = typeof consequence === 'string' && consequence.trim() !== '' ? consequence.trim() : undefined
  const sandboxMode = consequence !== undefined && consequence === riskObj?.['note']
    ? asRiskMode(riskObj['sandboxMode'])
    : undefined
  const parsedBody = typeof body === 'string' && body.trim() !== '' ? body.trim().slice(0, NEED_TEXT_CHARS) : undefined
  const questions = asQuestions(row['questions'])
  return {
    id, kind, agent, title, status, at,
    ...(parsedConsequence === undefined ? {} : { consequence: parsedConsequence }),
    ...(sandboxMode === undefined ? {} : { sandboxMode }),
    ...(parsedBody === undefined ? {} : { body: parsedBody }),
    ...(typeof repeatable === 'boolean' ? { repeatable } : {}),
    ...(questions === undefined ? {} : { questions }),
    ...(request === undefined ? {} : { request }),
    ...(wording === undefined ? {} : { wording }),
    ...(activity === undefined ? {} : { activity }),
    ...(typeof later === 'boolean' ? { later } : {}),
    ...(typeof snoozedUntil === 'number' ? { snoozedUntil } : {}),
    ...(parsedRisk === undefined ? {} : { risk: parsedRisk }),
    ...(parsedToolCall === undefined ? {} : { toolCall: parsedToolCall }),
    ...(parsedChannelId === undefined ? {} : { channelId: parsedChannelId }),
    ...(parsedSection === undefined ? {} : { section: parsedSection }),
    ...(typeof dismissed === 'boolean' ? { dismissed } : {}),
    ...(parsedCategory === undefined ? {} : { category: parsedCategory }),
    ...(parsedBasis === undefined ? {} : { basis: parsedBasis }),
    ...(typeof task === 'string' ? { task } : {}),
    ...(typeof project === 'string' ? { project } : {}),
    ...(typeof calendar === 'string' ? { calendar } : {}),
    ...(typeof goal === 'string' ? { goal } : {}),
    ...(parsedTargetHref === undefined ? {} : { targetHref: parsedTargetHref }),
  }
}

function approvalRisk(item: HomeInboxEntity): HomeRisk {
  const level = item.risk?.level
  if (level === 'low' || level === 'medium' || level === 'high') return level
  const tool = item.toolCall?.toolName
  if (tool !== undefined) {
    if (COMMAND_TOOLS.has(tool) || tool.startsWith('terminal_')) return 'high'
    if (MEDIUM_TOOLS.has(tool)) return 'medium'
  }
  return 'medium'
}

interface CaptureInputData {
  readonly kind?: 'task' | 'project' | undefined
  readonly title: string
  readonly projectId?: string | undefined
  readonly assignee?: { readonly kind: 'person' | 'agent'; readonly id: string } | undefined
  readonly due?: string | undefined
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const OPAQUE_ID_RE = /^(?:usr|hm|acc)[_-][0-9a-z_-]{6,}$/iu

function summarizeHome(entity: WorkspaceEntity): EntitySummary {
  const viewer = typeof entity['viewerName'] === 'string' ? entity['viewerName'].trim() : ''
  const title = viewer !== '' && viewer !== String(entity.id) && !UUID_RE.test(viewer) && !OPAQUE_ID_RE.test(viewer)
    ? `${viewer}'s Home`
    : 'Home'
  const needsCount = typeof entity['needsCount'] === 'number' ? entity['needsCount'] : 0
  const running = typeof entity['running'] === 'number' ? entity['running'] : 0
  const subtitle = needsCount > 0 || running > 0 ? `${needsCount} waiting · ${running} running` : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    icon: 'home',
    statusTone: needsCount > 0 ? 'warning' : running > 0 ? 'info' : 'neutral',
    href: `orsus://${HOME_KIND}/${encodeURIComponent(String(entity.id))}`,
  }
}

const canonicalInstantField: SemanticField<string> = {
  meta: {
    type: 'string',
    required: true,
    description: 'Canonical ISO-8601 UTC instant (as produced by Date.prototype.toISOString).',
    example: '2026-12-31T00:00:00.000Z',
  },
  parse(raw, fieldName) {
    if (typeof raw !== 'string' || !isCanonicalInstant(raw)) {
      return { ok: false, message: `Field '${fieldName}' must be an ISO-8601 instant.` }
    }
    return { ok: true, value: raw }
  },
}

type Outcome<R = JsonValue> = ApplyOutcome<R>

/** Whether `value` is exactly the text `Date.prototype.toISOString` produces, which the Space registry requires. */
function isCanonicalInstant(value: string): boolean {
  const epoch = Date.parse(value)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === value
}

function invalid(key: string, params?: Record<string, string | number>): WorkspaceActionInvalid {
  return new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

/**
 * The requests that wait for a member: the Inbox page's Priority list, newest first.
 * @param items - `inbox` entities of one member.
 * @param now - epoch milliseconds.
 * @returns the open, unsnoozed items that need more than an acknowledgement.
 */
export function waitingItems(items: readonly HomeInboxEntity[], now: number): HomeInboxEntity[] {
  return items.filter(item => isListed(item) && tabOf(item, now) === 'prio').toSorted((left, right) => right.at - left.at)
}

/** Whether a calendar entry stands on a day, following its weekly or working-day repetition. */
function standsOn({ day, repeat }: { readonly day: number; readonly repeat: unknown }, today: number): boolean {
  if (day === today) return true
  if (day > today) return false
  if (repeat === 'weekly') return (today - day) % 7 === 0
  const weekday = new Date(today * DAY_MS).getUTCDay()
  return repeat === 'weekdays' && weekday >= 1 && weekday <= 5
}

/** Calendar day of an instant in the Host's time zone, as the day number that stored dates use. */
function localDayOf(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/** Calendar day a due value names: a plain date names that date, an instant names the local day it falls on. */
function dueDayOf(due: string): number {
  return /^\d{4}-\d{2}-\d{2}$/u.test(due) ? Date.parse(due) / DAY_MS : localDayOf(Date.parse(due))
}

/** The `home` kind owner. Mount one per Host. */
export class HomeDomain {
  static readonly inject = homeDomainInject
  private readonly revisions = new AggregateRevisions()
  private readonly announcer: AggregateAnnouncer

  /**
   * @param ctx - Host context with the services in {@link homeDomainInject}.
   * @param config - tunables and the planner block storage.
   */
  constructor(private readonly ctx: Context, private readonly config: HomeDomainConfig & { readonly checklists: HomeChecklistDomain }) {
    this.announcer = new AggregateAnnouncer(ctx, HOME_KIND, actor => this.entity(actor).rev)
    ctx.effect(() => this.register(), 'home: workspace kind')
  }

  private register(): () => void {
    const reads = memberReads(this.ctx, actor => this.entity(actor))
    const disposers = [
      this.ctx.workspaceDomain.registerKind(HOME_KIND, {
        descriptor: {
          summary: 'Per-member Home dashboard aggregate (inbox needs, agenda, away summary, and layout).',
          searchableFields: ['viewerName'],
          summarize: summarizeHome,
        },
        list: (_filter: EntityFilter, actor) => reads.list(actor),
        get: (home, actor) => reads.read(home, actor),
      }),
      ...this.actions(),
      this.ctx.workspaceDomain.watch((change) => {
        if (change.patches.some(patch => WATCHED_KINDS.has(patch.kind))) this.announcer.mark(change.spaceId)
      }),
      () => { this.announcer.dispose() },
      this.ctx.provide('homeDomain', this),
    ]
    return () => { for (const dispose of disposers.toReversed()) dispose() }
  }

  private entity(actor: WorkspaceActor): WorkspaceEntity {
    const registry = this.ctx.spaceRegistry
    const now = Date.now()
    const items = this.openItems(actor)
    const workTasks = this.queryAll('task', actor)
    const workProjects = this.queryAll('project', actor)
    const workRuns = this.queryAll('run', actor)
    const people = asPersonMap(this.queryAll('person', actor))
    const snapshot = registry.snapshot(actor.spaceId, actor.id)
    const waiting = waitingItems(items, now)
    const preferences = this.ctx.get('memberPreferences')?.get(actor.id).home
    const agenda = this.agenda(snapshot, actor, now, workTasks, workRuns, people)
    const away = preferences?.lastVisitAt === undefined ? undefined : this.away(snapshot, actor, preferences.lastVisitAt, workRuns, people)
    const running = agenda.today.filter(row => row.type === 'task' && row.running && !row.done).length
    const worksAlone = this.worksAlone(actor, now)
    const connections = this.queryAll('connection', actor)
    const connectedAppsCount = connections?.filter(row => row['status'] !== 'disconnected').length
    const fields: HomeFields = {
      viewerName: people?.get(actor.id)?.name ?? registry.getPrincipal(actor.id)?.displayName ?? '',
      now: 0,
      needsCount: waiting.length,
      running,
      needs: waiting.slice(0, this.config.awaitingLimit).map(item => this.need(item, people)),
      today: agenda.today,
      later: agenda.later,
      ...away === undefined ? {} : { away },
      openTitles: agenda.titles,
      layout: layoutOf(preferences),
      onboarding: {
        dismissed: this.config.checklists.table('home_checklists').get(checklistKey(actor)) === true,
        steps: this.steps(snapshot, actor, workTasks, workProjects, people),
      },
      choices: this.choices(snapshot, actor, workProjects, people),
      ...(connectedAppsCount === undefined ? {} : { connectedAppsCount }),
      ...(worksAlone.length === 0 ? {} : { worksAlone }),
    }
    const rev = this.revisions.stamp(actor, JSON.stringify(fields))
    return { id: EntityId(actor.id), rev, ...fields, now }
  }

  private worksAlone(actor: WorkspaceActor, now: number): HomeWorksAloneRow[] {
    const host: { get(name: 'heartbeat'): HeartbeatTicks | undefined } = this.ctx
    const heartbeat = host.get('heartbeat')
    if (heartbeat === undefined) return []
    return this.ctx.residents.list()
      .filter(resident => resident.state !== 'archived' && resident.charter.personaPage.spaceId === actor.spaceId)
      .flatMap((resident) => {
        const tick = heartbeat.ticks(resident.id, { since: new Date(now - WORKS_ALONE_SHOWN_MS) })
          .find(entry => entry.state === 'reported')
        return tick?.summary === undefined || tick.sessionId === undefined ? [] : [{
          id: resident.id, name: resident.name, summary: tick.summary,
          sessionId: tick.sessionId, needsYou: tick.needsPerson === true,
        }]
      })
  }

  private queryAll(kind: string, actor: WorkspaceActor): WorkspaceEntity[] | undefined {
    const kept: WorkspaceEntity[] = []
    let cursor: string | undefined
    while (kept.length < WORKSPACE_SCAN_LIMIT) {
      let page: EntityPage
      try {
        page = this.ctx.workspaceDomain.query(kind, {
          limit: Math.min(PAGE_SIZE, WORKSPACE_SCAN_LIMIT - kept.length),
          ...(cursor === undefined ? {} : { cursor }),
        }, actor)
      } catch (_error: unknown) {
        // The kind may not be mounted in isolated Host configurations.
        return undefined
      }
      kept.push(...page.items)
      if (page.nextCursor === null || page.items.length === 0) break
      cursor = page.nextCursor
    }
    return kept
  }

  private openItems(actor: WorkspaceActor): HomeInboxEntity[] {
    const kept: HomeInboxEntity[] = []
    let cursor: string | undefined
    while (kept.length < this.config.inboxScanLimit) {
      let page: EntityPage
      try {
        page = this.ctx.workspaceDomain.query('inbox', {
          limit: Math.min(PAGE_SIZE, this.config.inboxScanLimit - kept.length),
          ...(cursor === undefined ? {} : { cursor }),
        }, actor)
      } catch (_error: unknown) {
        // The `inbox` kind may not be mounted in isolated Host configurations.
        break
      }
      for (const row of page.items) {
        const parsed = asInboxEntity(row)
        if (parsed !== undefined) kept.push(parsed)
      }
      if (page.nextCursor === null || page.items.length === 0) break
      cursor = page.nextCursor
    }
    return kept
  }

  private who(id: string, people?: ReadonlyMap<string, ParsedPerson>): HomeWho {
    const person = people?.get(id)
    if (person !== undefined) return { id, name: person.name, kind: person.kind }
    const resident = this.ctx.residents.get(ResidentId(id))
    if (resident !== undefined) return { id, name: resident.name, kind: 'agent' }
    const principal = this.ctx.spaceRegistry.getPrincipal(id)
    if (principal !== undefined) return { id, name: principal.displayName, kind: 'human' }
    // Items mirrored from a Work Session carry the author `session`; the client names it in the reader's language.
    return { id, name: id === 'session' ? id : '', kind: id === 'session' ? 'agent' : 'human' }
  }

  private need(item: HomeInboxEntity, people?: ReadonlyMap<string, ParsedPerson>): HomeNeed {
    const risk = item.kind === 'approval' ? approvalRisk(item) : undefined
    const channelId = item.channelId
    const sessionId = item.toolCall?.sessionId
    const targetHref = item.targetHref ?? (
      channelId !== undefined
        ? `orsus://group/${channelId}#approval=${item.id}`
        : sessionId !== undefined
          ? `orsus://session/${sessionId}#approval=${item.id}`
          : `orsus://inbox/${item.id}`
    )
    return {
      id: item.id, title: item.title, kind: item.kind, from: this.who(item.agent, people), at: item.at,
      ...item.consequence === undefined ? {} : { consequence: item.consequence },
      ...item.sandboxMode === undefined ? {} : { sandboxMode: item.sandboxMode },
      ...item.body === undefined ? {} : { body: item.body },
      ...item.repeatable === undefined ? {} : { repeatable: item.repeatable },
      ...item.questions === undefined ? {} : { questions: item.questions },
      ...item.activity === undefined ? {} : { activity: item.activity },
      ...item.request === undefined ? {} : { request: item.request },
      ...item.wording === undefined ? {} : { wording: item.wording },
      ...risk === undefined ? {} : { risk },
      ...channelId === undefined ? {} : { channelId },
      ...sessionId === undefined ? {} : { sessionId },
      targetHref,
      snoozable: item.kind !== 'approval',
    }
  }

  private agenda(
    snapshot: SpaceSnapshot,
    actor: WorkspaceActor,
    now: number,
    workTasks?: readonly WorkspaceEntity[],
    workRuns?: readonly WorkspaceEntity[],
    people?: ReadonlyMap<string, ParsedPerson>,
  ): {
    readonly today: HomeAgendaRow[]
    readonly later: HomeAgendaRow[]
    readonly titles: { id: string; title: string; key?: string }[]
  } {
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    // The local day after, which is 23 or 25 hours away when the clocks change.
    const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1).getTime()
    const blocks: (HomeAgendaRow & { readonly startsAt: number })[] = []
    const todayDay = localDayOf(now)
    try {
      const page = this.ctx.workspaceDomain.query('block', { limit: 100 }, actor)
      for (const row of page.items) {
        const { id: blockId, title, day, from, to, who, state, repeat } = row
        if (typeof blockId !== 'string' || typeof title !== 'string' || typeof day !== 'number'
          || typeof from !== 'number' || typeof to !== 'number' || state === 'canceled'
          || !standsOn({ day, repeat }, todayDay)
          || page.items.some(run => run['plan'] === blockId && run['day'] === todayDay)) continue
        const startsAt = dayStart.getTime() + Math.round(from * 3_600_000)
        const endsAt = dayStart.getTime() + Math.round(to * 3_600_000)
        const ownerId = typeof who === 'string' ? who : actor.id
        blocks.push({
          id: blockId, type: 'block', title, startsAt, endsAt, who: this.who(ownerId, people),
          running: state === 'running', done: state === 'done',
        })
      }
    } catch (_error: unknown) {
      // The `block` kind may not be mounted in isolated Host configurations.
    }
    const today: HomeAgendaRow[] = []
    const later: (HomeAgendaRow & { readonly dueAt: number })[] = []
    const titles: { id: string; title: string; key?: string }[] = []
    if (workTasks !== undefined) {
      const activeRunTasks = new Set(
        (workRuns ?? [])
          .filter(run => run['status'] === 'running')
          .map(run => run['task'])
          .filter((taskId): taskId is string => typeof taskId === 'string'),
      )
      for (const task of workTasks) {
        const title = task['title']
        const status = task['status']
        if (typeof title !== 'string' || typeof status !== 'string' || task['trashed'] === true || task['archived'] === true || status === 'canceled') continue
        const open = status !== 'done'
        if (open) titles.push({ id: task.id, title, key: task.id })
        const dueDay = typeof task['due'] === 'number' ? task['due'] : undefined
        const running = status === 'progress' || activeRunTasks.has(task.id)
        const owner = typeof task['assignee'] === 'string' ? this.who(task['assignee'], people) : undefined
        const by = typeof task['by'] === 'string' && task['by'] !== task['assignee'] ? this.who(task['by'], people) : undefined
        const row: HomeAgendaRow = {
          id: task.id, type: 'task', title, key: task.id, running, done: !open,
          ...(by?.kind === 'agent' ? { createdBy: by } : {}),
          ...(dueDay === undefined ? {} : { dueDay, dueAt: dueDay * DAY_MS }),
          ...(owner === undefined ? {} : { who: owner }),
        }
        const dueToday = dueDay !== undefined && (dueDay === todayDay || (dueDay < todayDay && open))
        if (dueToday || running) today.push(row)
        else if (open && dueDay !== undefined && dueDay > todayDay) later.push({ ...row, dueAt: dueDay * DAY_MS })
      }
    } else {
      const names = new Map(snapshot.principals.map(person => [person.id, person.displayName]))
      const agentNames = new Map([...snapshot.agents, ...snapshot.directoryAgents ?? []].map(agent => [agent.id, agent.name]))
      const verification = new Set(snapshot.taskMeta.filter(task => task.verificationFor != null).map(task => task.pageId))
      for (const page of snapshot.pages) {
        if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || page.status === 'cancelled' || verification.has(page.id)) continue
        const open = page.status !== 'done'
        if (open) titles.push({ id: page.id, title: page.title, ...page.taskKey === undefined ? {} : { key: page.taskKey } })
        const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
        const dueAt = page.dueAt === null ? undefined : Date.parse(page.dueAt)
        const running = page.status === 'running'
        const owner = page.assigneeAgentId !== null
          ? { id: page.assigneeAgentId, name: agentNames.get(page.assigneeAgentId) ?? '', kind: 'agent' as const }
          : meta?.ownerPrincipalId == null ? undefined : { id: meta.ownerPrincipalId, name: names.get(meta.ownerPrincipalId) ?? '', kind: 'human' as const }
        const row: HomeAgendaRow = {
          id: page.id, type: 'task', title: page.title, running, done: !open,
          ...page.taskKey === undefined ? {} : { key: page.taskKey },
          ...dueAt === undefined || Number.isNaN(dueAt) ? {} : { dueAt },
          ...owner === undefined ? {} : { who: owner },
        }
        const dueToday = dueAt !== undefined && dueAt < dayEnd && (dueAt >= dayStart.getTime() || open)
        if (dueToday || running) today.push(row)
        else if (open && dueAt !== undefined && dueAt >= dayEnd) later.push({ ...row, dueAt })
      }
    }
    later.sort((left, right) => left.dueAt - right.dueAt)
    today.sort((left, right) => (left.startsAt ?? left.dueAt ?? 0) - (right.startsAt ?? right.dueAt ?? 0))
    const timed = blocks.toSorted((left, right) => left.startsAt - right.startsAt)
    return { today: [...timed, ...today], later: later.slice(0, this.config.dueTaskLimit), titles }
  }

  private away(
    snapshot: SpaceSnapshot,
    actor: WorkspaceActor,
    since: number,
    workRuns?: readonly WorkspaceEntity[],
    people?: ReadonlyMap<string, ParsedPerson>,
  ): HomeAwayRow[] {
    if (workRuns !== undefined) {
      const activityAt = new Map<string, number>()
      try {
        for (const entry of this.ctx.workspaceDomain.activity({ entityKind: 'run', limit: 50 }, actor).items) {
          if (!activityAt.has(entry.target.id)) activityAt.set(entry.target.id, entry.at)
        }
      } catch (_error: unknown) {
        // Activity ledger may be unavailable in isolated Host configurations.
      }
      const ended: HomeAwayRow[] = []
      for (const run of workRuns) {
        const title = run['title']
        const status = run['status']
        const startedAt = run['startedAt']
        if (typeof title !== 'string' || (status !== 'done' && status !== 'stopped') || typeof startedAt !== 'number') continue
        const endedAt = activityAt.get(run.id) ?? startedAt
        if (!(endedAt > since)) continue
        const who = typeof run['agent'] === 'string' ? this.who(run['agent'], people) : undefined
        ended.push({ id: run.id, title, outcome: status === 'stopped' ? 'failed' : 'finished', endedAt, ...who === undefined ? {} : { who } })
      }
      return ended.toSorted((left, right) => right.endedAt - left.endedAt).slice(0, this.config.awayRunLimit)
    }
    const titles = new Map(snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page.title]))
    const ended: HomeAwayRow[] = []
    for (const run of snapshot.runs) {
      const title = titles.get(run.taskPageId)
      const endedAt = run.endedAt === null ? Number.NaN : Date.parse(run.endedAt)
      if (title === undefined || !(endedAt > since) || (run.phase !== 'submitted' && run.phase !== 'failed')) continue
      ended.push({ id: run.id, title, outcome: run.phase === 'failed' ? 'failed' : 'finished', endedAt })
    }
    return ended.toSorted((left, right) => right.endedAt - left.endedAt).slice(0, this.config.awayRunLimit)
  }

  private steps(
    snapshot: SpaceSnapshot,
    actor: WorkspaceActor,
    workTasks?: readonly WorkspaceEntity[],
    workProjects?: readonly WorkspaceEntity[],
    people?: ReadonlyMap<string, ParsedPerson>,
  ): HomeStep[] {
    const humans = new Set(snapshot.principals.filter(principal => principal.kind === 'account' || principal.kind === 'local-user').map(principal => principal.id))
    const verification = new Set(snapshot.taskMeta.filter(task => task.verificationFor != null).map(task => task.pageId))
    const hasAgent = people !== undefined
      ? [...people.values()].some(person => person.kind === 'agent' && person.status === 'active')
      : this.ctx.residents.list().length > 0
    const hasTask = workTasks !== undefined
      ? workTasks.some(task => task['trashed'] !== true)
      : snapshot.pages.some(page => page.kind === 'task' && page.lifecycle === 'active' && !verification.has(page.id))
    const hasInvite = people !== undefined
      ? [...people.values()].some(person => person.kind === 'human' && person.status === 'active' && person.id !== actor.id)
      : snapshot.members.some(other => other.status === 'active' && other.principalId !== actor.id && humans.has(other.principalId))
    const hasProject = workProjects !== undefined
      ? workProjects.some(project => project['status'] === 'active')
      : snapshot.projects.some(project => project.status === 'active')
    return [
      { id: 'agent', done: hasAgent },
      { id: 'task', done: hasTask },
      { id: 'invite', done: hasInvite },
      { id: 'project', done: hasProject },
      { id: 'folder', done: snapshot.mounts.some(mount => mount.status === 'active') },
    ]
  }

  private choices(
    snapshot: SpaceSnapshot,
    actor: WorkspaceActor,
    workProjects?: readonly WorkspaceEntity[],
    people?: ReadonlyMap<string, ParsedPerson>,
  ): HomeChoices {
    const roles = new Map(this.ctx.residents.list().map(resident => [String(resident.id), resident.charter.role?.title]))
    const projects = workProjects !== undefined
      ? workProjects
        .filter(project => project['status'] === 'active' && typeof project['name'] === 'string')
        .map(project => ({ id: project.id, title: project['name'] as string }))
      : snapshot.projects.filter(project => project.status === 'active').map(project => ({ id: project.projectId, title: project.title }))
    if (people !== undefined) {
      const humans = [...people.values()]
        .filter(person => person.kind === 'human' && person.status === 'active' && person.role !== 'viewer')
        .map(person => ({ id: person.id, name: person.name }))
        .toSorted((left, right) => Number(right.id === actor.id) - Number(left.id === actor.id))
      const agents = [...people.values()]
        .filter(person => person.kind === 'agent' && person.status === 'active')
        .map((person) => {
          const role = roles.get(person.id)
          return { id: person.id, name: person.name, ...(role === undefined || role === '' ? {} : { role }) }
        })
      return { projects, people: humans, agents }
    }
    const names = new Map(snapshot.principals.map(person => [person.id, person]))
    const humans = snapshot.members.flatMap((row) => {
      const person = names.get(row.principalId)
      const human = person?.kind === 'account' || person?.kind === 'local-user'
      return row.status === 'active' && row.role !== 'guest' && human ? [{ id: row.principalId, name: person.displayName }] : []
    })
    const agent = (row: { readonly id: string; readonly name: string }): { id: string; name: string; role?: string } => {
      const role = roles.get(row.id)
      return { id: row.id, name: row.name, ...role === undefined || role === '' ? {} : { role } }
    }
    return {
      projects,
      people: humans.toSorted((left, right) => Number(right.id === actor.id) - Number(left.id === actor.id)),
      agents: [
        ...(snapshot.directoryAgents ?? []).filter(row => row.status === 'active').map(agent),
        ...snapshot.agents.filter(row => row.mayOwnTasks && row.status === 'active').map(agent),
      ],
    }
  }

  private patch(actor: WorkspaceActor): Outcome<{ readonly id: string }> {
    const { rev } = this.entity(actor)
    return { value: { id: actor.id }, patches: [{ kind: HOME_KIND, id: EntityId(actor.id), rev, op: 'put' }] }
  }


  private target(actor: WorkspaceActor): ActionPlan['target'] {
    return { kind: HOME_KIND, id: EntityId(actor.id) }
  }

  private memberRef(actor: WorkspaceActor): MemberRef {
    return { kind: 'human', principal: actor.id }
  }

  private actions(): (() => void)[] {
    const define = memberActions(this.ctx)
    const registry = this.ctx.spaceRegistry
    const sk = this.ctx.workspaceDomain.schemaKit
    const sectionField = sk.enum(HOME_SECTION_IDS)
    const captureInput = sk.object({
      kind: sk.optional(sk.enum(['task', 'project'] as const)),
      title: sk.string({ trim: true, min: 1, max: CAPTURE_TITLE_MAX, aliases: ['name'] }),
      projectId: sk.optional(sk.entityRef('project', { aliases: ['project'] })),
      assignee: sk.optional(sk.struct({
        kind: sk.enum(['person', 'agent'] as const),
        id: sk.entityRef('person'),
      })),
      due: sk.optional(canonicalInstantField),
    })
    const inboxIdInput = sk.object({
      id: sk.entityRef('inbox', { aliases: ['itemId', 'inboxId'] }),
    })
    const layoutInput = sk.object({
      order: sk.array(sectionField, { max: HOME_SECTION_IDS.length }),
      hidden: sk.array(sectionField, { max: HOME_SECTION_IDS.length }),
    }, {
      refine: (value) => {
        const order = value['order']
        const hidden = value['hidden']
        if (!Array.isArray(order) || order.length !== HOME_SECTION_IDS.length || new Set(order).size !== HOME_SECTION_IDS.length) {
          return 'a layout lists every section once'
        }
        if (!Array.isArray(hidden) || new Set(hidden).size !== hidden.length) {
          return 'a section is hidden once'
        }
        return undefined
      },
    })
    const dismissInput = sk.object({ dismissed: sk.boolean() })
    const awayInput = sk.object({ at: sk.number({ int: true, min: 0 }) })
    const trashInput = sk.object({
      id: sk.entityRef('task', { aliases: ['taskId'] }),
      revision: sk.string({ min: 1, max: 200 }),
    })
    const prefs = () => this.requirePreferences()
    return [
      presenceReportAction(this.ctx, define, actor => this.target(actor)),
      define('capture', 'Quick-capture a task or project from Home.', 'task', captureInput, (input, actor) => {
        const requestId = `home-capture:${randomUUID()}`
        if (input.kind === 'project') {
          return {
            target: { kind: 'project', id: EntityId('new'), label: input.title },
            text: { key: 'home.captured', params: { title: input.title } },
            apply: async () => {
              const created = await this.ctx.workspaceDomain.act('createProject', { name: input.title }, actor)
              if (created.ok) {
                const projectId = createdId(created.value)
                return { ...this.patch(actor), value: { id: projectId, projectId, spaceId: actor.spaceId, source: 'work', kind: 'project' } }
              }
              if (created.status === 'invalid' && created.reason.key === 'act.unknown-action') {
                const project = await registry.applyProject({
                  spaceId: actor.spaceId, actorId: actor.id, action: 'create', requestId, project: { title: input.title },
                })
                return { ...this.patch(actor), value: { id: project.projectId, projectId: project.projectId, spaceId: actor.spaceId } }
              }
              throw invalid(created.reason.key)
            },
            inverse: (outcome) => {
              const value = outcome.value as { id: string; source?: string }
              return value.source === 'work' ? { action: 'purgeProject', input: { id: value.id } } : undefined
            },
          }
        }
        const workProjects = this.queryAll('project', actor)
        if (workProjects !== undefined) {
          if (input.projectId !== undefined && !workProjects.some(project => project.id === input.projectId && project['status'] === 'active')) {
            throw invalid('home.project-unknown')
          }
        } else if (input.projectId !== undefined && registry.getPage(input.projectId)?.spaceId !== actor.spaceId) {
          throw invalid('home.project-unknown')
        }
        const { assignee } = input
        if (assignee?.kind === 'agent') {
          const hasResident = this.ctx.residents.get(ResidentId(assignee.id))?.charter.personaPage.spaceId === actor.spaceId
          const hasSpaceAgent = registry.getAgent(assignee.id)?.spaceId === actor.spaceId
          if (!hasResident && !hasSpaceAgent) throw invalid('home.assignee-unknown')
        }
        if (assignee?.kind === 'person' && !registry.listMembers(actor.spaceId).some(row => row.principalId === assignee.id && row.status === 'active')) {
          throw invalid('home.assignee-unknown')
        }
        return {
          target: { kind: 'task', id: EntityId('new'), label: input.title },
          text: { key: 'home.captured', params: { title: input.title } },
          apply: async () => {
            if (workProjects !== undefined) {
              const workResult = await this.fileWorkTask(actor, input, workProjects)
              if (workResult !== undefined) return { ...this.patch(actor), value: workResult }
            }
            const result = await this.file(actor, requestId, input)
            const page = registry.getPage(result.id)
            const revision = page === undefined ? undefined : pageMutationRevision(page)
            return { ...this.patch(actor), value: { ...result, ...revision === undefined ? {} : { revision } } }
          },
          inverse: (outcome) => {
            const value = outcome.value as { id: string; revision?: string; source?: string }
            if (value.source === 'work') return { action: 'deleteTask', input: { id: value.id } }
            return value.revision === undefined ? undefined : { action: 'trashCapture', input: { id: value.id, revision: value.revision } }
          },
        }
      }),
      define('trashCapture', 'Trash a task captured directly into the Space registry.', 'task', trashInput, (input, actor) => {
        const page = registry.getPage(input.id)
        if (page?.spaceId !== actor.spaceId || page.kind !== 'task') throw invalid('home.task-not-found')
        return {
          target: { kind: 'task', id: EntityId(input.id), label: page.title },
          text: { key: 'home.capture-undone', params: { title: page.title } },
          apply: async () => {
            try {
              await registry.trashPage(input.id, { expectedStateRevision: input.revision })
            } catch (error) {
              if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') throw invalid('home.task-changed')
              if (error instanceof SpaceStateError) throw invalid('home.capture-denied', { reason: error.code })
              throw error
            }
            return this.patch(actor)
          },
        }
      }),
      define('remindLater', 'Snooze a waiting inbox item from Home.', 'inbox', inboxIdInput, (input, actor) => {
        const item = this.requireItem(input.id, actor)
        const until = Date.now() + REMIND_LATER_MS
        return {
          target: { kind: 'inbox', id: EntityId(item.id), label: item.title },
          text: { key: 'home.snoozed', params: { title: item.title } },
          apply: async () => {
            await this.ctx.humanInbox.snooze(item.id, until, this.memberRef(actor))
            return { ...this.patch(actor), value: { until } }
          },
          inverse: () => ({ action: 'wakeInbox', input: { id: item.id } }),
        }
      }),
      define('wakeInbox', 'Clear the snoozed or deferred state on an inbox item.', 'inbox', inboxIdInput, (input, actor) => {
        const item = this.requireItem(input.id, actor)
        return {
          target: { kind: 'inbox', id: EntityId(item.id), label: item.title },
          text: { key: 'home.woken', params: { title: item.title } },
          apply: async () => {
            await this.ctx.humanInbox.setLater(item.id, false, this.memberRef(actor))
            return this.patch(actor)
          },
        }
      }),
      define('setHomeLayout', 'Save the member Home section order and hidden sections.', HOME_KIND, layoutInput, (input, actor) => {
        const before = layoutOf(prefs().get(actor.id).home)
        return {
          target: this.target(actor),
          text: { key: 'home.layout-saved' },
          apply: async () => {
            await this.storeLayout(actor, input.order, input.hidden)
            return this.patch(actor)
          },
          inverse: () => ({ action: 'setHomeLayout', input: { order: [...before.order], hidden: [...before.hidden] } }),
        }
      }),
      define('dismissOnboarding', 'Dismiss or restore the Home getting-started onboarding checklist.', HOME_KIND, dismissInput, (input, actor) => {
        const key = checklistKey(actor)
        const before = this.config.checklists.table('home_checklists').get(key) === true
        return {
          target: this.target(actor),
          text: { key: input.dismissed ? 'home.onboarding-dismissed' : 'home.onboarding-restored' },
          apply: async () => {
            await this.config.checklists.transaction((transaction) => {
              const table = transaction.table('home_checklists')
              if (input.dismissed) table.put(key, true)
              else table.delete(key)
            })
            return this.patch(actor)
          },
          inverse: () => ({ action: 'dismissOnboarding', input: { dismissed: before } }),
        }
      }),
      define('markAwaySeen', 'Update the member last-visit timestamp for the Home away summary.', HOME_KIND, awayInput, (input, actor) => {
        const before = prefs().get(actor.id).home.lastVisitAt
        return {
          target: this.target(actor),
          text: { key: 'home.away-seen' },
          apply: async () => {
            await prefs().update(actor.id, { home: { lastVisitAt: input.at } })
            return this.patch(actor)
          },
          ...before === undefined ? {} : { inverse: () => ({ action: 'markAwaySeen', input: { at: before } }) },
        }
      }),
    ]
  }

  private requirePreferences(): MemberPreferences {
    const preferences = this.ctx.get('memberPreferences')
    if (preferences === undefined) throw invalid('home.preferences-unavailable')
    return preferences
  }

  private async storeLayout(actor: WorkspaceActor, order: readonly HomeSectionName[], hidden: readonly HomeSectionName[]): Promise<void> {
    // A layout equal to the default is stored as empty lists; any other keeps its whole order.
    const isDefault = order.every((section, index) => section === HOME_SECTION_IDS[index])
      && hidden.length === HOME_HIDDEN_DEFAULT.length && HOME_HIDDEN_DEFAULT.every(name => hidden.includes(name))
    await this.requirePreferences().update(actor.id, {
      home: { sectionOrder: isDefault ? [] : order, hiddenSections: isDefault ? [] : [...hidden] },
    })
  }

  private requireItem(item: string, actor: WorkspaceActor): HumanInboxItem {
    const found = this.ctx.humanInbox.get(InboxItemId(item))
    if (found === undefined || !found.to.includes(actor.id)) throw invalid('home.inbox-not-found')
    return found
  }

  /** File a task through `workspace-work` actions when mounted; returns undefined if `createTask` is not registered. */
  private async fileWorkTask(
    actor: WorkspaceActor,
    input: CaptureInputData,
    workProjects: readonly WorkspaceEntity[],
  ): Promise<{ readonly id: string; readonly projectId: string; readonly spaceId: string; readonly source: 'work' } | undefined> {
    let targetProjectId = input.projectId
    if (targetProjectId === undefined) {
      const existing = workProjects.find(project => project['status'] === 'active' && project['name'] === this.config.inboxProjectTitle)
      if (existing !== undefined) {
        targetProjectId = existing.id
      } else {
        const createdProject = await this.ctx.workspaceDomain.act('createProject', { name: this.config.inboxProjectTitle }, actor)
        if (!createdProject.ok) {
          if (createdProject.status === 'invalid' && createdProject.reason.key === 'act.unknown-action') return undefined
          throw invalid(createdProject.reason.key)
        }
        targetProjectId = createdId(createdProject.value)
      }
    }
    const created = await this.ctx.workspaceDomain.act('createTask', {
      title: input.title,
      project: targetProjectId,
      ...(input.assignee === undefined ? {} : { assignee: input.assignee.id }),
      ...(input.due === undefined ? {} : { due: dueDayOf(input.due) }),
    }, actor)
    if (!created.ok) {
      if (created.status === 'invalid' && created.reason.key === 'act.unknown-action') return undefined
      throw invalid(created.reason.key)
    }
    return { id: createdId(created.value), projectId: targetProjectId, spaceId: actor.spaceId, source: 'work' }
  }

  /** File a task in the member's Space, in a chosen project when one is named, and for a chosen owner. */
  private async file(
    actor: WorkspaceActor, requestId: string, input: CaptureInputData,
  ): Promise<{ readonly id: string; readonly projectId: string; readonly spaceId: string }> {
    const registry = this.ctx.spaceRegistry
    const { title, assignee, projectId, due } = input
    const ownerPersonId = assignee === undefined ? actor.id : assignee.kind === 'person' ? assignee.id : undefined
    const agreement = assignee === undefined && due === undefined ? undefined : {
      requestId: `home-capture:${requestId}`, objective: title, acceptanceCriteria: '',
      ...ownerPersonId === undefined ? {} : { ownerPersonId },
      ...due === undefined ? {} : { dueAt: due },
    }
    const authorize = (): void => undefined
    try {
      if (projectId === undefined && agreement === undefined) {
        const result = await registry.captureTask({
          spaceId: actor.spaceId, actorId: actor.id, requestId, title, inboxProjectTitle: this.config.inboxProjectTitle,
        }, authorize)
        return { ...result, spaceId: actor.spaceId }
      }
      const base = {
        spaceId: actor.spaceId, actorId: actor.id, requestId, title, inboxProjectTitle: this.config.inboxProjectTitle,
        ...agreement === undefined ? {} : { taskAgreement: agreement },
        ...assignee?.kind === 'agent' ? { assigneeAgentId: assignee.id } : {},
      }
      if (projectId === undefined) {
        const { page, projectId: filed } = await registry.createInboxTask(base, authorize)
        return { id: page.id, projectId: filed, spaceId: actor.spaceId }
      }
      const { page } = await registry.createPage({
        spaceId: actor.spaceId, actorId: actor.id, requestId: `home-capture:${requestId}`, title,
        kind: 'task', bodyKind: 'prose', mediaType: agreement === undefined ? 'text/markdown' : 'text/plain',
        initialTaskProjectId: projectId,
        ...assignee?.kind === 'agent' ? { assigneeAgentId: assignee.id } : {},
        ...agreement === undefined
          ? { status: 'queued' as const, plannedTask: { objective: title, acceptanceCriteria: '' } }
          : { taskAgreement: agreement },
      }, authorize)
      return { id: page.id, projectId, spaceId: actor.spaceId }
    } catch (error) {
      if (error instanceof SpaceStateError) throw invalid('home.capture-denied', { reason: error.code })
      throw error
    }
  }
}

function checklistKey(actor: WorkspaceActor): string {
  return JSON.stringify([actor.spaceId, actor.id])
}

/** The member's stored layout, completed with every section the page has. */
function layoutOf(stored: { readonly sectionOrder: readonly string[]; readonly hiddenSections: readonly string[] } | undefined): HomeFields['layout'] {
  const known = (name: string): name is HomeSectionName => (HOME_SECTION_IDS as readonly string[]).includes(name)
  const ordered = (stored?.sectionOrder ?? []).filter(known)
  const order = [...ordered]
  // A section added after the layout was saved stands behind the section it follows by default.
  HOME_SECTION_IDS.forEach((name, index) => {
    if (order.includes(name)) return
    const before = index === 0 ? -1 : order.indexOf(HOME_SECTION_IDS[index - 1] ?? name)
    order.splice(before === -1 ? order.length : before + 1, 0, name)
  })
  const hidden = (stored?.hiddenSections ?? []).filter(known)
  // A layout saved without a section that starts hidden keeps it hidden.
  return {
    order,
    hidden: [...hidden, ...HOME_HIDDEN_DEFAULT.filter(name => !ordered.includes(name) && !hidden.includes(name))],
  }
}

export { HOME_ACTIONS }
