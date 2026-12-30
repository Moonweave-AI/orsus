/**
 * Detail view and side peek of one person, agent, team, or vacant role:
 * recorded figures as StatCards, recent work, capabilities, and files, with zero empty blocks.
 */
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft, ArrowUpRight, Bot, CircleCheck, ClipboardList, Clock, FileText, Hourglass, Inbox, MessageSquare,
  Plus, Shield,
} from 'lucide-react'
import {
  Button, CliMark, EmptyState, FileTypeIcon, IconEllipsisOutlineRegular, IconSettingsOutlineRegular,
  IconUserOutlineRegular, IconWarningTriangleOutlineRegular, Menu, SidePeekContext,
  StatRow, TaskStatusIcon, Toast, TrayCard, WeekCard, countWriting, durationParts, durationWriting, fileSizeText, kit,
  type TaskStatusIconStatus, type WeekFigureWords, formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { Activity, ago as relativeAgo } from './Activity.tsx'
import {
  AGENT_HARNESS_IDS,
  PurgeDialog,
  QuickDialog,
  RestoreDialog,
  RetireDialog,
  readAgentHarnessId,
  syncTeamMembers,
} from './Dialogs.tsx'
import { modelName, outcomeErrorText, type OrgController, type OrgModel, type Outcome } from './controller.ts'
import {
  memberFigures, memberFiles, memberRecentWork,
  type MemberFileRow, type MemberWorkRow,
} from './figures.ts'
import { capabilityName, grantedCapabilities } from './capability-names.ts'
import type { PeopleT } from './locales.ts'
import type { WorksAloneApi } from './WorksAlone.tsx'
import { formatCount } from './count-label.ts'
import { teamDisplayName } from './team-name.ts'
import { TeamDeleteDialog, toPickerItems } from './team-controls.tsx'
import { MemberAvatar } from './MemberAvatar.tsx'
import { AgentProfile, type AgentProfileTab } from './Profile.tsx'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { Badge, Dropdown, IconButton, InlineText, PersonAvatar, PersonPicker, PropertyGrid, PropertyRow, SelectMenu } = kit
const MessageIcon: kit.LabIcon = ({ size = 16 }) => <MessageSquare size={size} aria-hidden="true" />

interface SidePeekEnvWithHeaderActions {
  readonly body: HTMLElement | null
  readonly headerActions?: HTMLElement | null
}

function useSidePeekHeaderActionsHost(): HTMLElement | null {
  const peekEnv = useContext(SidePeekContext) as SidePeekEnvWithHeaderActions | undefined
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (peekEnv === undefined) {
      setHost(null)
      return
    }
    if (peekEnv.headerActions !== undefined && peekEnv.headerActions !== null) {
      setHost(peekEnv.headerActions)
      return
    }
    const header = peekEnv.body?.parentElement?.previousElementSibling
    if (!(header instanceof HTMLElement)) {
      setHost(null)
      return
    }
    const slot = document.createElement('span')
    slot.dataset['peekHeaderActions'] = 'people'
    slot.style.display = 'inline-flex'
    slot.style.alignItems = 'center'
    slot.style.gap = '4px'
    const closeBtn = header.lastElementChild
    if (closeBtn !== null) header.insertBefore(slot, closeBtn)
    else header.appendChild(slot)
    setHost(slot)
    return () => {
      slot.remove()
      setHost(null)
    }
  }, [peekEnv])
  return host
}

/** Id prefix that selects a vacant role instead of a person. */
export const ROLE_PEEK_PREFIX = 'role:'

/** Id prefix that selects a team detail view in the side peek. */
export const TEAM_PEEK_PREFIX = 'team:'

/** Entity opener callback routed through `ctx.entityRegistry`. */
export type OpenRelatedEntity = (kind: 'task' | 'file' | 'doc' | 'session', id: string) => void

/** What a person can open on an agent's computer. */
export type ComputerSurface = 'desktop' | 'browser' | 'terminal' | 'files'
/** Opens a surface of an agent's own computer; resolves to the refusal, if any. */
export type OpenAgentComputer = (residentId: string, surface: ComputerSurface) => Promise<string | undefined>

const COMPUTER_SURFACES: readonly ComputerSurface[] = ['desktop', 'browser', 'terminal', 'files']

/** The "Open computer" button of an agent, with the state of its computer. */
function ComputerButton({ t, agent, open, onRefused }: {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly open: OpenAgentComputer
  readonly onRefused: (reason: string) => void
}): ReactNode {
  const [menu, setMenu] = useState(false)
  return (
    <Menu open={menu} onClose={() => { setMenu(false) }}
      items={COMPUTER_SURFACES.map(id => ({ id, label: t(`computer.${id}`) }))}
      onSelect={(id) => {
        setMenu(false)
        const surface = COMPUTER_SURFACES.find(entry => entry === id)
        if (surface === undefined) return
        void open(agent.id, surface).then(
          (refused) => { if (refused !== undefined) onRefused(refused) },
          () => { onRefused(t('reason.unavailable')) },
        )
      }}
      anchor={(
        <Button size="sm" variant="secondary" aria-expanded={menu} data-computer-button={agent.id}
          onClick={() => { setMenu(!menu) }}>
          {t('computer.open')} · {t(`computer.state.${agent.computer ?? 'none'}`)}
        </Button>
      )} />
  )
}

interface PersonNavigationProps {
  /** Absent when the Environment tab is not installed. */
  readonly openComputer?: OpenAgentComputer | undefined
  readonly locale?: string | undefined
  /** Navigate to the Messages panel, opening or creating a DM with `personId` when supplied. */
  readonly openMessages?: ((personId?: string) => void) | undefined
  /** Navigate to the Inbox panel. */
  readonly openInbox?: (() => void) | undefined
  /** Open another person, role, or team inside the side peek. */
  readonly openPeek?: ((id: string) => void) | undefined
  /** Expand a person or agent into the full-page view inside Org & agents. */
  readonly onExpandPage?: ((id: string) => void) | undefined
  /** Return from the full-page member view to the Org & agents overview. */
  readonly onBackToOrg?: (() => void) | undefined
  /** Render in full-page proportions instead of side-peek proportions. */
  readonly fullPage?: boolean | undefined
  /** Open a related workspace entity (`task`, `file`, `doc`, `session`) on its owning service. */
  readonly openEntity?: OpenRelatedEntity | undefined
  /** Launch Swarm session or Observatory view for this Org member/agent. */
  readonly launchSwarm?: ((detail: {
    readonly mode: 'session' | 'observatory'
    readonly teamId?: string
    readonly agentIds?: readonly string[]
  }) => void) | undefined
}

/** Notice payload displayed by {@link PeopleOutcomeToast}. */
export interface PeopleNotice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<Outcome>) | undefined
}

/**
 * Render a People action outcome toast with optional undo action.
 * @param props - Active notice, translator, report callback, and dismiss handler.
 * @returns The toast element, or `null` when no notice is active.
 */
export function PeopleOutcomeToast({
  notice,
  t,
  onReport,
  onDone,
}: {
  readonly notice: PeopleNotice | null
  readonly t: PeopleT
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onDone: () => void
}): ReactNode {
  if (notice === null) return null
  const undo = notice.undo
  return (
    <Toast
      text={notice.text}
      {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
      {...undo === undefined ? {} : {
        actions: [{
          label: t('undo'),
          onClick: () => { onDone(); void undo().then((outcome) => { onReport(outcome, t('undone')) }) },
        }],
      }}
      onDone={onDone}
    />
  )
}

/** Props of {@link PersonPeek}; the renderer binds `useModel` from the `hooks` compartment. */
export interface PersonPeekProps extends PersonNavigationProps {
  readonly t: PeopleT
  readonly id: string
  readonly commands: OrgController
  readonly useModel: SnapshotSelectorHook<OrgModel>
  /** Host calls of "Works on its own" in the settings dialog. */
  readonly worksAlone: WorksAloneApi | undefined
}

type DialogKind = 'profile' | 'retire' | 'restore' | 'purge'

/**
 * Detail view or side peek body of an entity opened from Org & agents or an entity reference.
 * @param props - copy, the entity id, the commands, and the model hook.
 * @returns the person, agent, team, or vacant-role detail, or a notice when it no longer exists.
 */
export function PersonPeek({
  t, id, commands, useModel, worksAlone, locale, openMessages, openInbox, openPeek, onExpandPage, onBackToOrg, fullPage, openEntity,
  launchSwarm,
  openComputer,
}: PersonPeekProps): ReactNode {
  const model = useModel(state => state)
  const [dialog, setDialog] = useState<DialogKind | null>(null)
  const [profileTab, setProfileTab] = useState<AgentProfileTab>('overview')
  const [notice, setNotice] = useState<PeopleNotice | null>(null)
  useEffect(() => commands.onPersonAction(() => { setNotice(null) }), [commands])
  const headerActionsHost = useSidePeekHeaderActionsHost()
  const openDialog = (kind: DialogKind, tab?: AgentProfileTab): void => {
    if (kind === 'profile') setProfileTab(tab ?? 'overview')
    setDialog(kind)
  }
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
  }
  let body: ReactNode
  const role = id.startsWith(ROLE_PEEK_PREFIX) ? model.roles.find(row => row.id === id.slice(ROLE_PEEK_PREFIX.length)) : undefined
  const teamTarget = id.startsWith(TEAM_PEEK_PREFIX) ? model.teams.find(row => row.id === id.slice(TEAM_PEEK_PREFIX.length)) : undefined
  const person = model.people.find(row => row.id === id)
  if (role !== undefined) {
    body = (
      <VacantRole
        t={t}
        role={role}
        model={model}
        commands={commands}
        onReport={report}
        onAssign={(holder) => { void commands.assign(role.id, holder).then((outcome) => { report(outcome, t('peek.assigned')) }) }}
      />
    )
  } else if (teamTarget !== undefined) {
    body = (
      <TeamBody
        t={t}
        team={teamTarget}
        model={model}
        commands={commands}
        openPeek={openPeek}
        headerActionsHost={headerActionsHost}
        onReport={report}
      />
    )
  } else if (person === undefined) {
    body = (
      <EmptyState
        compact={fullPage !== true}
        illustration="missing"
        title={t('peek.gone.title')}
        body={t('peek.gone')}
        action={onBackToOrg === undefined
          ? undefined
          : <Button variant="primary" onClick={onBackToOrg}>{t('member.backToOrg')}</Button>}
      />
    )
  } else {
    const mine = model.roles.find(row => row.id === person.roleId)
    const team = model.teams.find(row => row.id === mine?.team)
    body = person.kind === 'agent'
      ? (
        <AgentBody
          t={t}
          agent={person}
          role={mine}
          team={team}
          commands={commands}
          model={model}
          locale={locale}
          openMessages={openMessages}
          openInbox={openInbox}
          onExpandPage={onExpandPage}
          onBackToOrg={onBackToOrg}
          fullPage={fullPage}
          openEntity={openEntity}
          launchSwarm={launchSwarm}
          headerActionsHost={fullPage === true ? null : headerActionsHost}
          onOpen={openDialog}
          onReport={report}
          openComputer={openComputer}
          onRefused={(reason) => { setNotice({ text: reason, tone: 'danger' }) }}
        />
      )
      : (
        <HumanBody
          t={t}
          person={person}
          role={mine}
          model={model}
          locale={locale}
          openMessages={openMessages}
          openInbox={openInbox}
          onExpandPage={onExpandPage}
          onBackToOrg={onBackToOrg}
          fullPage={fullPage}
          openEntity={openEntity}
        />
      )
    if (dialog === 'profile' && person.kind === 'agent') {
      body = (
        <>
          {body}
          <AgentProfile
            key={person.id}
            t={t}
            agent={person}
            people={model.people}
            allowances={model.allowances}
            roles={model.roles}
            teams={model.teams}
            commands={commands}
            modelOptions={model.modelOptions ?? []}
            defaultModel={model.defaultModel}
            defaultAutonomy={model.defaultAutonomy}
            plugins={model.plugins ?? []}
            locale={locale}
            worksAlone={worksAlone}
            openInbox={openInbox}
            initialTab={profileTab}
            onRetire={() => { setDialog('retire') }}
            onRestore={() => { setDialog('restore') }}
            onPurge={() => { setDialog('purge') }}
            onClose={() => { setDialog(null) }}
            onDone={report}
          />
        </>
      )
    }
    if (dialog === 'retire') {
      body = (
        <>
          {body}
          <RetireDialog
            t={t}
            agent={person}
            receivers={model.people.filter(row => row.status === 'active' && row.id !== person.id)}
            commands={commands}
            onClose={() => { setDialog(null) }}
            onDone={(outcome, name) => { report(outcome, t('retired.done', { name })) }}
          />
        </>
      )
    }
    if (dialog === 'restore') {
      body = (
        <>
          {body}
          <RestoreDialog
            t={t}
            agent={person}
            defaultAutonomy={model.defaultAutonomy}
            commands={commands}
            onClose={() => { setDialog(null) }}
            onDone={(outcome, name) => { report(outcome, t('restored.done', { name })) }}
          />
        </>
      )
    }
    if (dialog === 'purge') {
      body = (
        <>
          {body}
          <PurgeDialog
            t={t}
            agent={person}
            commands={commands}
            onClose={() => { setDialog(null) }}
            onDone={(outcome, name) => { report(outcome, t('forever.done', { name })) }}
          />
        </>
      )
    }
  }
  return (
    <div className={fullPage === true ? css.memberPage : css.peek}>
      <div className={fullPage === true ? css.memberPageBody : css.peekBody}>{body}</div>
      <PeopleOutcomeToast notice={notice} t={t} onReport={report} onDone={() => { setNotice(null) }} />
    </div>
  )
}

interface MenuRow {
  readonly id: string
  readonly label: string
  readonly danger?: boolean
  readonly disabled?: boolean
  readonly onSelect: () => void
}

function agentMenuItems({ t, agent, role, model, commands, onReport, onOpen }: {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly role: RoleEntity | undefined
  readonly model: OrgModel
  readonly commands: OrgController
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onOpen: (dialog: 'retire' | 'restore' | 'purge') => void
}): MenuRow[] {
  const purge: MenuRow = { id: 'purge', label: t('delete.forever'), danger: true, onSelect: () => { onOpen('purge') } }
  if (agent.status === 'retired') return [{ id: 'restore', label: t('restore'), onSelect: () => { onOpen('restore') } }, purge]
  return [
    {
      id: 'pause', label: agent.paused === true ? t('peek.resume') : t('peek.pause'),
      onSelect: () => {
        const nextPaused = agent.paused !== true
        void commands.updateAgent(agent.id, { paused: nextPaused }).then((outcome) => {
          onReport(outcome, t(nextPaused ? 'peek.paused' : 'peek.resumed', { name: agent.name }))
        })
      },
    },
    {
      id: 'duplicate', label: t('peek.duplicate'),
      onSelect: () => {
        void commands.createAgent({
          name: `${agent.name} 2`,
          model: agent.model ?? model.defaultModel ?? model.modelOptions?.[0]?.id ?? '',
          about: agent.about ?? '',
          ...(agent.avatar === undefined || agent.avatar === '' ? {} : { avatar: agent.avatar }),
          ...(agent.prompt === undefined || agent.prompt === '' ? {} : { prompt: agent.prompt }),
          ...(agent.autonomy === 'ask' || agent.autonomy === 'auto' || agent.autonomy === 'full' ? { autonomy: agent.autonomy } : {}),
        }).then((outcome) => { onReport(outcome, t('peek.duplicated', { name: agent.name })) })
      },
    },
    ...role === undefined ? [] : [{
      id: 'unassign', label: t('peek.unassign'),
      onSelect: () => { void commands.assign(role.id, null).then((outcome) => { onReport(outcome, t('peek.unassigned')) }) },
    }],
    { id: 'retire', label: t('retire'), danger: true, onSelect: () => { onOpen('retire') } },
    purge,
  ]
}

function teamMenuItems(t: PeopleT, team: TeamEntity, model: OrgModel, onDelete: () => void): MenuRow[] {
  const blocked = model.roles.some(role => role.team === team.id) && !model.teams.some(item => item.id !== team.id)
  return [{ id: 'delete', label: t('teams.delete'), danger: true, disabled: blocked, onSelect: onDelete }]
}

function MoreMenu({ t, width, items }: { readonly t: PeopleT; readonly width: number; readonly items: MenuRow[] }) {
  return (
    <Dropdown
      align="end"
      width={width}
      label={t('more')}
      trigger={p => (
        <IconButton
          icon={IconEllipsisOutlineRegular}
          size="xs"
          label={t('more')}
          ref={p.ref}
          onClick={p.onClick}
          aria-haspopup={p['aria-haspopup']}
          aria-expanded={p['aria-expanded']}
        />
      )}
    >
      {close => items.map(item => (
        <button
          key={item.id}
          type="button"
          className={item.danger === true ? `${css.menuItem} ${css.danger}` : css.menuItem}
          role="menuitem"
          disabled={item.disabled}
          onClick={() => { close(); item.onSelect() }}
        >
          {item.label}
        </button>
      ))}
    </Dropdown>
  )
}

interface BodyProps { readonly t: PeopleT; readonly model: OrgModel }

function agentStateLabel(
  t: PeopleT,
  agent: PersonEntity,
  liveActivity: kit.Activity,
): { readonly label: string; readonly waiting: boolean } {
  if (agent.status === 'retired') return { label: t('retired.badge'), waiting: false }
  if (agent.status === 'removed') return { label: t('state.removed'), waiting: false }
  switch (liveActivity) {
    case 'approval': return { label: t('state.waiting'), waiting: true }
    case 'tool': return { label: t('state.working'), waiting: false }
    case 'listening':
    case 'thinking':
    case 'reading':
    case 'writing':
    case 'blocked':
    case 'handoff':
    case 'done':
    case 'offline':
    case 'paused':
    case 'idle':
      return { label: t(`state.${liveActivity}`), waiting: false }
  }
}

function BackToOrg({ t, onBack }: { readonly t: PeopleT; readonly onBack: () => void }): ReactNode {
  return (
    <div>
      <Button size="xs" variant="ghost" icon={<ArrowLeft size={14} aria-hidden="true" />} onClick={onBack}>
        {t('member.backToOrg')}
      </Button>
    </div>
  )
}

function MemberFiguresRow({
  t, locale, model, person,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly model: OrgModel
  readonly person: PersonEntity
}): ReactNode {
  const [now] = useState(() => Date.now())
  const figures = useMemo(() => memberFigures(model, person, now), [model, person, now])
  if (Object.values(figures).every(figure => figure === undefined)) return null
  const words: WeekFigureWords = {
    hours: t('stat.hours'), minutes: t('stat.minutes'), today: t('stat.today'), same: t('stat.same'),
    more: amount => t('stat.more', { amount }), less: amount => t('stat.less', { amount }),
    last: t('stat.last7d'), before: t('stat.vsBefore'), picture: label => t('stat.sparkLabel', { label }),
  }
  const shared = { words, locale, now }
  const duration = durationWriting(locale, words)
  return (
    <StatRow label={person.name}>
      <WeekCard {...shared} figure={figures.finished} label={t('stat.finished')} icon={<Bot size={16} aria-hidden="true" />}
        writing={countWriting(locale, t('stat.runs.one'), t('stat.runs'))} />
      <WeekCard {...shared} figure={figures.worked} label={t('member.worked')} icon={<Clock size={16} aria-hidden="true" />} writing={duration} />
      <WeekCard {...shared} figure={figures.tasks} label={t('member.tasksDone')} icon={<CircleCheck size={16} aria-hidden="true" />} better="more"
        writing={countWriting(locale, t('stat.tasks.one'), t('stat.tasks'))} />
      <WeekCard {...shared} figure={figures.answer} label={t('member.answerTime')} icon={<Hourglass size={16} aria-hidden="true" />} better="less" form="line"
        writing={duration} />
    </StatRow>
  )
}

function taskIconStatus(status: string): TaskStatusIconStatus {
  if (status === 'backlog' || status === 'todo' || status === 'progress' || status === 'review' || status === 'done' || status === 'canceled') {
    return status
  }
  return 'todo'
}

function runStatusLabel(t: PeopleT, status: string): string {
  switch (status) {
    case 'running': return t('run.running')
    case 'done': return t('run.done')
    case 'stopped': return t('run.stopped')
    default: return t('run.planned')
  }
}

function RecentWorkCard({
  t, locale, items, openEntity,
}: {
  readonly t: PeopleT
  readonly locale?: string | undefined
  readonly items: readonly MemberWorkRow[]
  readonly openEntity?: OpenRelatedEntity | undefined
}): ReactNode {
  if (items.length === 0) return null
  const formatDuration = (ms: number): string => {
    const { hours, minutes } = durationParts(ms)
    if (hours === 0) return `${minutes === 0 ? '<1' : String(minutes)} ${t('stat.minutes')}`
    return minutes === 0 ? `${hours} ${t('stat.hours')}` : `${hours} ${t('stat.hours')} ${minutes} ${t('stat.minutes')}`
  }
  return (
    <TrayCard icon={<ClipboardList size={16} aria-hidden="true" />} title={t('member.recentWork')}>
      <div className={css.trayList}>
        {items.map((row) => {
          const target: { readonly kind: 'session' | 'task'; readonly id: string } | undefined = openEntity === undefined
            ? undefined
            : row.sessionId !== undefined
              ? { kind: 'session', id: row.sessionId }
              : row.taskKey !== undefined
                ? { kind: 'task', id: row.taskKey }
                : undefined
          const meta: string[] = []
          if (row.kind === 'run') meta.push(runStatusLabel(t, row.status))
          else if (row.kind === 'decision') meta.push(t('decision.answered'))
          if (row.filesChanged !== undefined) {
            meta.push(t(row.filesChanged === 1 ? 'run.filesChanged.one' : 'run.filesChanged', { count: row.filesChanged }))
          }
          if (row.durationMs !== undefined) meta.push(formatDuration(row.durationMs))
          if (row.at !== undefined) meta.push(relativeAgo(row.at, locale))
          const inner = (
            <>
              {row.kind === 'task'
                ? <TaskStatusIcon status={taskIconStatus(row.status)} size={14} />
                : row.kind === 'decision'
                  ? <Inbox size={14} className={css.rowIcon} aria-hidden="true" />
                  : <span className={css.stateDot} data-tone={row.status === 'running' ? 'data' : row.status === 'done' ? 'ok' : undefined} />}
              <span className={`${css.name} ${css.grow} ${css.trunc}`}>{row.title}</span>
              {row.taskKey !== undefined && <span className={css.caption}>{row.taskKey}</span>}
              <span className={`${css.caption} ${css.trunc}`}>{meta.join(' · ')}</span>
            </>
          )
          return target === undefined
            ? <div key={row.id} className={css.workRow}>{inner}</div>
            : (
              <button key={row.id} type="button" className={`${css.workRow} ${css.workRowBtn}`} onClick={() => { openEntity?.(target.kind, target.id) }}>
                {inner}
              </button>
            )
        })}
      </div>
    </TrayCard>
  )
}

function MemberFilesCard({
  locale, t, items, openEntity,
}: {
  readonly locale?: string | undefined
  readonly t: PeopleT
  readonly items: readonly MemberFileRow[]
  readonly openEntity?: OpenRelatedEntity | undefined
}): ReactNode {
  if (items.length === 0) return null
  return (
    <TrayCard icon={<FileText size={16} aria-hidden="true" />} title={t('member.files')}>
      <div className={css.trayList}>
        {items.map((item) => {
          const canOpen = openEntity !== undefined && (item.entityKind === 'file' || item.entityKind === 'doc')
          const diff = [
            ...(item.added !== undefined && item.added > 0 ? [`+${item.added}`] : []),
            ...(item.deleted !== undefined && item.deleted > 0 ? [`−${item.deleted}`] : []),
          ].join(' ')
          const meta = [
            ...(item.size !== undefined && item.size > 0 ? [fileSizeText(item.size)] : []),
            ...(diff !== '' ? [diff] : []),
            ...(item.at !== undefined ? [relativeAgo(item.at, locale)] : []),
          ].join(' · ')
          const inner = (
            <>
              {item.entityKind === 'doc'
                ? <FileText size={16} className={css.rowIcon} aria-hidden="true" />
                : <FileTypeIcon path={item.name} size={16} />}
              <span className={`${css.name} ${css.grow} ${css.trunc}`}>{item.name}</span>
              {meta !== '' && <span className={css.caption}>{meta}</span>}
            </>
          )
          return canOpen
            ? (
              <button
                key={item.id}
                type="button"
                className={`${css.workRow} ${css.workRowBtn}`}
                onClick={() => { openEntity(item.entityKind as 'file' | 'doc', item.id) }}
              >
                {inner}
              </button>
            )
            : <div key={item.id} className={css.workRow}>{inner}</div>
        })}
      </div>
    </TrayCard>
  )
}

function allowanceScopeLabel(t: PeopleT, scope: string): string {
  if (scope === 'always') return t('allowance.scope.always')
  if (scope === 'hour') return t('allowance.scope.hour')
  if (scope === 'session') return t('allowance.scope.session')
  return scope
}

function AgentBody({
  t, agent, role, team, commands, model, locale, openMessages, openInbox, onExpandPage, onBackToOrg, fullPage,
  openEntity, launchSwarm, headerActionsHost, onOpen, onReport, openComputer, onRefused,
}: BodyProps & PersonNavigationProps & {
  readonly agent: PersonEntity
  readonly role: RoleEntity | undefined
  readonly team: TeamEntity | undefined
  readonly commands: OrgController
  readonly headerActionsHost: HTMLElement | null
  readonly onOpen: (dialog: DialogKind, tab?: AgentProfileTab) => void
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onRefused: (reason: string) => void
}): ReactNode {
  const retired = agent.status === 'retired'
  const live = kit.useAgentActivity(!retired ? agent.id : '')
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const waiting = agent.waiting ?? []
  const state = agentStateLabel(t, agent, live.activity)
  const effectiveAutonomy = agent.autonomy ?? model.defaultAutonomy ?? 'auto'
  const route = agent.model ?? model.defaultModel
  const creatorId = agent.by ?? agent.createdBy
  const creator = creatorId === undefined ? undefined : model.people.find(row => row.id === creatorId)
  const activeAllowances = model.allowances.filter(item => item.agent === agent.id && item.status === 'active')
  const grantedPerms = grantedCapabilities(t, agent.perms ?? {}, model.plugins, locale)
  const recentWork = useMemo(() => memberRecentWork(model, agent), [model, agent])
  const files = useMemo(() => memberFiles(model, agent), [model, agent])

  const dispatchSwarm = (mode: 'session' | 'observatory'): void => {
    const detail = {
      mode,
      agentIds: [agent.id],
      ...team === undefined ? {} : { teamId: team.id },
    }
    if (launchSwarm !== undefined) {
      launchSwarm(detail)
      return
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('orsus:launch-org-swarm', { detail }))
    }
  }
  const clusterItems: MenuRow[] = retired ? [] : [
    { id: 'cluster-run', label: t('peek.runSwarm'), onSelect: () => { dispatchSwarm('session') } },
    { id: 'cluster-view', label: t('peek.swarmView'), onSelect: () => { dispatchSwarm('observatory') } },
  ]
  const moreMenu = (
    <MoreMenu t={t} width={220} items={[...clusterItems, ...agentMenuItems({ t, agent, role, model, commands, onReport, onOpen })]} />
  )
  const harnessId = readAgentHarnessId(agent)
  const harnessLabel = (AGENT_HARNESS_IDS as readonly string[]).includes(harnessId)
    ? t(`harness.${harnessId as (typeof AGENT_HARNESS_IDS)[number]}`)
    : harnessId

  return (
    <>
      {headerActionsHost !== null && createPortal(moreMenu, headerActionsHost)}
      {onBackToOrg !== undefined && <BackToOrg t={t} onBack={onBackToOrg} />}
      <div className={css.memberHeroCard}>
        <div className={css.phead}>
          <PersonAvatar
            id={agent.id}
            kind="agent"
            name={agent.name}
            avatar={agent.avatar}
            size={40}
            live={!retired}
          />
          <div className={`${css.grow} ${css.col}`}>
            <div className={css.line}>
              <h3 className={`${css.ptitle} ${css.trunc}`}>{agent.name}</h3>
              <span className={css.stateChip} data-waiting={state.waiting || undefined}>
                {state.waiting && <span className={css.waitDot} aria-hidden="true" />}
                {state.label}
              </span>
            </div>
            <span className={`${css.sub} ${css.trunc}`}>
              {role === undefined ? t('role.none') : `${role.name} · ${teamDisplayName(team, t) ?? ''}`}
            </span>
          </div>
          <div className={css.pheadActions}>
            {retired && <Badge>{t('retired.badge')}</Badge>}
            {fullPage !== true && onExpandPage !== undefined && (
              <Button size="xs" variant="ghost" icon={<ArrowUpRight size={14} aria-hidden="true" />} onClick={() => { onExpandPage(agent.id) }}>
                {t('member.openPage')}
              </Button>
            )}
          </div>
        </div>
        {agent.about !== undefined && agent.about.trim() !== '' && <p className={css.sub}>{agent.about}</p>}
        {(!retired || headerActionsHost === null) && (
          <div className={css.actions}>
            {!retired && (
              <>
                <Button size="sm" variant="secondary" icon={<MessageIcon size={16} />} onClick={() => { openMessages?.(agent.id) }}>
                  {t('peek.message')}
                </Button>
                {openComputer !== undefined
                  // An agent bound to a project, this computer, or a throwaway environment has no computer of its own.
                  && (agent.computer !== undefined || (agent.environment?.mode ?? 'own') === 'own')
                  && <ComputerButton t={t} agent={agent} open={openComputer} onRefused={onRefused} />}
                <Button variant="ghost" size="sm" icon={<IconSettingsOutlineRegular size={16} />} onClick={() => { onOpen('profile') }}>
                  {t('configure')}
                </Button>
              </>
            )}
            {headerActionsHost === null && moreMenu}
          </div>
        )}
      </div>

      <MemberFiguresRow t={t} locale={locale} model={model} person={agent} />

      {waiting.length > 0 && (
        <TrayCard icon={<Inbox size={16} aria-hidden="true" />} title={t('peek.waiting')}>
          <div className={css.trayList}>
            {waiting.map(item => (
              <button key={item.id} type="button" className={`${css.workRow} ${css.workRowBtn}`} onClick={() => { openInbox?.() }}>
                <span className={css.waitDot} aria-hidden="true" />
                <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.title}</span>
                <span className={css.caption}>{t('activity.decideInInbox')}</span>
              </button>
            ))}
          </div>
        </TrayCard>
      )}

      <div className={fullPage === true ? css.memberGrid : css.memberStack}>
        <RecentWorkCard t={t} locale={locale} items={recentWork} openEntity={openEntity} />

        <TrayCard
          icon={<Shield size={16} aria-hidden="true" />}
          title={t('member.mayDo')}
          actions={!retired ? (
            <Button size="xs" variant="ghost" onClick={() => { onOpen('profile', 'permissions') }}>
              {t('member.editInConfig')}
            </Button>
          ) : undefined}
        >
          <div className={css.propsHost}>
            <PropertyGrid>
              <PropertyRow label={t('peek.autonomy')}>
                <span className={css.col}>
                  <span>{t(`autonomy.${effectiveAutonomy}`)}</span>
                  {(agent.autonomy ?? null) === null && <span className={css.caption}>{t('peek.default')}</span>}
                </span>
              </PropertyRow>
              <PropertyRow label={t('peek.model')}>
                {route === undefined ? <span className={css.dim}>{t('not.set')}</span> : modelName(model.modelOptions, route)}
              </PropertyRow>
              {harnessId !== 'orsus' && <PropertyRow label={t('peek.harness')}><span className={css.line}><CliMark id={harnessId} />{harnessLabel}</span></PropertyRow>}
              {team !== undefined && (
                <PropertyRow label={t('peek.team')}>
                  <span className={css.line}>
                    <span className={css.tdot} data-cat={Math.max(0, model.teams.indexOf(team)) % 6} />
                    {teamDisplayName(team, t)}
                  </span>
                </PropertyRow>
              )}
              {creatorId !== undefined && <PropertyRow label={t('peek.createdBy')}>{creator?.name ?? formatUiPrimitiveText('gone.person')}</PropertyRow>}
            </PropertyGrid>
          </div>

          {grantedPerms.length > 0 && (
            <div className={css.capChips}>
              {grantedPerms.map(({ name, levels }) => (
                <span key={name} className={css.capChip}>
                  <span className={css.name}>{name}</span>
                  <span className={css.caption}>{levels.map(level => t(`level.${level}`)).join(' / ')}</span>
                </span>
              ))}
            </div>
          )}

          {activeAllowances.length > 0 && (
            <div className={css.traySubsec}>
              <h4 className={css.pheading}>{t('profile.allowances.title')}</h4>
              {activeAllowances.map(item => (
                <div key={item.id} className={css.workRow}>
                  <span className={`${css.name} ${css.grow} ${css.trunc}`}>
                    {capabilityName(t, item.capability, model.plugins, locale)}
                  </span>
                  <span className={css.caption}>
                    {allowanceScopeLabel(t, item.scope)} · {t('allowance.uses', { uses: item.uses })}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={revokingId === item.id}
                    onClick={() => {
                      setRevokingId(item.id)
                      void commands.revokeAllowance(item.id).then((outcome) => {
                        setRevokingId(null)
                        onReport(outcome, t('allowance.revoked'))
                      })
                    }}
                  >
                    {t('allowance.revoke')}
                  </Button>
                </div>
              ))}
            </div>
          )}

        </TrayCard>

        <MemberFilesCard t={t} locale={locale} items={files} openEntity={openEntity} />
      </div>

      <Activity
        t={t}
        commands={commands}
        people={model.people}
        locale={locale}
        openInbox={openInbox}
        entityId={agent.id}
        compact
        trayTitle={t('org.changes')}
        hideWhenEmpty
        onNotice={onReport}
      />
    </>
  )
}

function HumanBody({
  t, person, role, model, locale, openMessages, openInbox, onExpandPage, onBackToOrg, fullPage, openEntity,
}: BodyProps & PersonNavigationProps & {
  readonly person: PersonEntity
  readonly role: RoleEntity | undefined
}): ReactNode {
  const ownedTeams = model.teams.filter(team => team.owner === person.id)
  const owns = ownedTeams.map(team => teamDisplayName(team, t))
  const ownedTeamIds = new Set<string>(ownedTeams.map(team => team.id))
  const escalations = model.people.flatMap((agent) => {
    if (agent.kind !== 'agent') return []
    const agentRole = model.roles.find(r => r.id === agent.roleId)
    const belongs = agentRole !== undefined && ownedTeamIds.has(agentRole.team)
    if (!belongs) return []
    return (agent.waiting ?? []).map(item => ({ ...item, from: agent }))
  })
  const canMessage = person.self !== true && person.status === 'active'
  const recentWork = useMemo(() => memberRecentWork(model, person), [model, person])
  const files = useMemo(() => memberFiles(model, person), [model, person])
  const statusText = person.status === 'removed'
    ? t('state.removed')
    : person.status === 'invited'
      ? t('state.none')
      : t('state.active')
  const spaceRole = person.spaceRole === 'owner' || person.spaceRole === 'admin' || person.spaceRole === 'member' || person.spaceRole === 'guest'
    ? person.spaceRole
    : undefined
  const roleBadge = spaceRole !== undefined
    ? (person.self === true ? t(`member.roleYou.${spaceRole}`) : t(`member.role.${spaceRole}`))
    : (person.self === true ? t('member.you') : undefined)
  const formattedHandle = person.handle !== undefined && person.handle.trim() !== ''
    ? (person.handle.trim().startsWith('@') ? person.handle.trim() : `@${person.handle.trim()}`)
    : undefined
  const subtitle = person.title ?? role?.name
    ?? (person.status === 'invited' ? t('invited.roster') : person.status === 'removed' ? t('state.removed') : '')

  return (
    <>
      {onBackToOrg !== undefined && <BackToOrg t={t} onBack={onBackToOrg} />}
      <div className={css.memberHeroCard}>
        <div className={css.phead}>
          <MemberAvatar id={person.id} kind="human" name={person.name} avatar={person.avatar} size={40} />
          <div className={`${css.grow} ${css.col}`}>
            <div className={css.line}>
              <h3 className={`${css.ptitle} ${css.trunc}`}>{person.name}</h3>
              {roleBadge !== undefined && <Badge>{roleBadge}</Badge>}
              <span className={css.stateChip}>{statusText}</span>
            </div>
            {subtitle !== '' && <span className={`${css.sub} ${css.trunc}`}>{subtitle}</span>}
            {person.providers !== undefined && person.providers.length > 0 && (
              <span className={css.identityPills}>
                {person.providers.map(provider => <Badge key={provider}>{t(`provider.${provider}`)}</Badge>)}
              </span>
            )}
          </div>
          {fullPage !== true && onExpandPage !== undefined && (
            <div className={css.pheadActions}>
              <Button size="xs" variant="ghost" icon={<ArrowUpRight size={14} aria-hidden="true" />} onClick={() => { onExpandPage(person.id) }}>
                {t('member.openPage')}
              </Button>
            </div>
          )}
        </div>
        {canMessage && (
          <div className={css.actions}>
            <Button size="sm" variant="secondary" icon={<MessageIcon size={16} />} onClick={() => { openMessages?.(person.id) }}>
              {t('peek.message')}
            </Button>
          </div>
        )}
        {(formattedHandle !== undefined
          || person.email !== undefined
          || (person.providers !== undefined && person.providers.length > 0)
          || owns.length > 0) && (
          <div className={css.propsHost}>
            <PropertyGrid>
              {formattedHandle !== undefined && <PropertyRow label={t('peek.handle')}>{formattedHandle}</PropertyRow>}
              {person.email !== undefined && <PropertyRow label={t('peek.email')}>{person.email}</PropertyRow>}
              {person.providers !== undefined && person.providers.length > 0 && (
                <PropertyRow label={t('peek.providers')}>
                  {person.providers.map(provider => t(`provider.${provider}`)).join(t('list.sep'))}
                </PropertyRow>
              )}
              {owns.length > 0 && <PropertyRow label={t('peek.owns')}>{owns.join(t('list.sep'))}</PropertyRow>}
            </PropertyGrid>
          </div>
        )}
      </div>

      <MemberFiguresRow t={t} locale={locale} model={model} person={person} />

      {escalations.length > 0 && (
        <TrayCard icon={<Inbox size={16} aria-hidden="true" />} title={t('peek.escalations')}>
          <div className={css.trayList}>
            {escalations.map(item => (
              <button key={item.id} type="button" className={`${css.workRow} ${css.workRowBtn}`} onClick={() => { openInbox?.() }}>
                <PersonAvatar id={item.from.id} kind="agent" name={item.from.name} avatar={item.from.avatar} size={20} />
                <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.from.name}: {item.title}</span>
                <span className={css.caption}>{t('activity.decideInInbox')}</span>
              </button>
            ))}
          </div>
        </TrayCard>
      )}

      {(recentWork.length > 0 || files.length > 0) && (
        <div className={fullPage === true ? css.memberGrid : css.memberStack}>
          <RecentWorkCard t={t} locale={locale} items={recentWork} openEntity={openEntity} />
          <MemberFilesCard t={t} locale={locale} items={files} openEntity={openEntity} />
        </div>
      )}
    </>
  )
}

function TeamBody({
  t, team, model, commands, openPeek, headerActionsHost, onReport,
}: BodyProps & {
  readonly team: TeamEntity
  readonly commands: OrgController
  readonly openPeek?: ((id: string) => void) | undefined
  readonly headerActionsHost: HTMLElement | null
  readonly onReport: (outcome: Outcome, done: string) => void
}): ReactNode {
  const [addingRole, setAddingRole] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const teamIndex = Math.max(0, model.teams.findIndex(item => item.id === team.id))
  const displayName = teamDisplayName(team, t)
  const teamRoles = model.roles.filter(role => role.team === team.id)
  const parentTeam = team.parent === undefined ? undefined : model.teams.find(item => item.id === team.parent)
  const activePeople = model.people.filter(item => item.status !== 'retired' && item.status !== 'removed')
  const roleMemberIds = [...new Set(teamRoles.flatMap(role => role.holder === undefined ? [] : [role.holder]))]
  const memberIds = new Set<string>(roleMemberIds)
  if (team.owner !== undefined) memberIds.add(team.owner)
  const members = [...memberIds]
    .map(memberId => model.people.find(item => item.id === memberId))
    .filter((item): item is PersonEntity => item !== undefined && item.status !== 'retired' && item.status !== 'removed')
  const otherTeams = model.teams.filter(item => item.id !== team.id)
  const [mergeInto, setMergeInto] = useState<string>(otherTeams.find(item => item.isDefault === true)?.id ?? otherTeams[0]?.id ?? '')
  const moreMenu = (
    <MoreMenu t={t} width={200} items={teamMenuItems(t, team, model, () => { setConfirmDelete(true) })} />
  )

  return (
    <>
      {headerActionsHost !== null && createPortal(moreMenu, headerActionsHost)}
      <div className={css.memberHeroCard}>
        <div className={css.phead}>
          <span className={css.teamPeekDot} data-cat={teamIndex % 6} aria-hidden="true" />
          <div className={`${css.grow} ${css.col}`}>
            <InlineText
              as="h3"
              className={`${css.ptitle} ${css.trunc}`}
              value={displayName}
              ariaLabel={t('quick.team.name')}
              onCommit={(next) => {
                const clean = next.trim()
                if (clean !== '' && clean !== team.name && clean !== displayName.trim()) {
                  void commands.renameTeam(team.id, clean).then((outcome) => { onReport(outcome, t('team.updated', { name: clean })) })
                }
              }}
            />
            <span className={`${css.sub} ${css.trunc}`}>
              {formatCount(t, 'count.roles', teamRoles.length)} · {formatCount(t, 'teams.memberCount', members.length)}
            </span>
          </div>
          <div className={css.pheadActions}>
            {team.isDefault === true && team.nameKey === undefined && <Badge>{t('team.default.badge')}</Badge>}
            {headerActionsHost === null && moreMenu}
          </div>
        </div>

        <div className={css.propsHost}>
          <PropertyGrid>
            <PropertyRow label={t('coordinator')}>
              <PersonPicker
                people={toPickerItems(activePeople)}
                value={team.owner ?? null}
                allowUnassigned
                unassignedLabel={t('none')}
                ariaLabel={t('coordinator')}
                agentBadgeLabel={t('agent')}
                size="sm"
                onChange={(owner) => {
                  void commands.setTeamOwner(team.id, owner).then((outcome) => { onReport(outcome, t('team.updated', { name: displayName })) })
                }}
              />
            </PropertyRow>
            {parentTeam !== undefined && (
              <PropertyRow label={t('teams.parent')}>
                <button type="button" className={css.linkBtn} onClick={() => { openPeek?.(`${TEAM_PEEK_PREFIX}${parentTeam.id}`) }}>
                  <span className={css.name}>{teamDisplayName(parentTeam, t)}</span>
                </button>
              </PropertyRow>
            )}
            {team.purpose.trim() !== '' && team.purpose !== team.name && (
              <PropertyRow label={t('peek.purpose')}>{team.purpose}</PropertyRow>
            )}
          </PropertyGrid>
        </div>
      </div>

      <TrayCard
        title={t('view.roles')}
        actions={<Button size="xs" variant="ghost" onClick={() => { setAddingRole(true) }}><Plus size={12} aria-hidden="true" />{t('add.role')}</Button>}
      >
        {teamRoles.length === 0 ? <p className={css.caption}>{t('roles.empty')}</p> : (
          <div className={css.trayList}>
            {teamRoles.map((role) => {
              const holder = model.people.find(item => item.id === role.holder)
              const targetId = holder === undefined ? `${ROLE_PEEK_PREFIX}${role.id}` : holder.id
              return (
                <button key={role.id} type="button" className={`${css.workRow} ${css.workRowBtn}`} onClick={() => { openPeek?.(targetId) }}>
                  {holder !== undefined
                    ? <PersonAvatar id={holder.id} kind={holder.kind} name={holder.name} avatar={holder.avatar} size={20} />
                    : <span className={css.vacAvSmall}><IconUserOutlineRegular size={12} /></span>}
                  <span className={`${css.name} ${css.grow} ${css.trunc}`}>{role.name}</span>
                  {holder !== undefined ? <span className={css.caption}>{holder.name}</span> : <Badge>{t('vacant')}</Badge>}
                </button>
              )
            })}
          </div>
        )}
      </TrayCard>

      <TrayCard
        title={t('teams.members')}
        actions={(
          <PersonPicker
            multiple
            people={toPickerItems(activePeople)}
            value={roleMemberIds}
            placeholder={t('teams.members.placeholder')}
            ariaLabel={t('teams.members.assign')}
            agentBadgeLabel={t('agent')}
            size="sm"
            onChange={(nextIds) => {
              void syncTeamMembers({
                team,
                roles: model.roles,
                people: activePeople,
                nextMemberIds: nextIds,
                defaultRoleName: t('teams.members.roleName'),
                commands,
              }).then((outcome) => {
                if (outcome !== undefined) onReport(outcome, t('teams.members.updated'))
              })
            }}
          />
        )}
      >
        {members.length === 0 ? <p className={css.caption}>{t('members.none')}</p> : (
          <div className={css.trayList}>
            {members.map(member => (
              <button key={member.id} type="button" className={`${css.workRow} ${css.workRowBtn}`} onClick={() => { openPeek?.(member.id) }}>
                <PersonAvatar id={member.id} kind={member.kind} name={member.name} avatar={member.avatar} size={20} />
                <span className={`${css.name} ${css.grow} ${css.trunc}`}>{member.name}</span>
                {team.owner === member.id && <Badge>{t('coordinator')}</Badge>}
              </button>
            ))}
          </div>
        )}
      </TrayCard>

      {addingRole && (
        <QuickDialog
          t={t}
          kind="role"
          teams={model.teams}
          roles={model.roles}
          people={activePeople}
          defaultTeam={team.id}
          commands={commands}
          onClose={() => { setAddingRole(false) }}
          onDone={(outcome, name) => { onReport(outcome, t('role.created', { name })) }}
        />
      )}

      {confirmDelete && (
        <TeamDeleteDialog
          t={t}
          name={displayName}
          roleCount={teamRoles.length}
          otherTeams={otherTeams}
          mergeInto={mergeInto}
          onMergeChange={setMergeInto}
          onClose={() => { setConfirmDelete(false) }}
          onDelete={(targetMerge) => {
            void commands.deleteTeam(team.id, targetMerge).then((outcome) => {
              onReport(outcome, t('team.deleted', { name: displayName }))
              setConfirmDelete(false)
            })
          }}
        />
      )}
    </>
  )
}

function VacantRole({
  t, role, model, commands, onReport, onAssign,
}: BodyProps & {
  readonly role: RoleEntity
  readonly commands: OrgController
  readonly onReport: (outcome: Outcome, done: string) => void
  readonly onAssign: (holder: string) => void
}): ReactNode {
  const team = model.teams.find(row => row.id === role.team)
  const candidates = model.people.filter(
    row => row.status !== 'retired' && row.status !== 'removed' && row.roleId === undefined && row.title === undefined,
  )
  return (
    <div className={css.memberHeroCard}>
      <div className={css.phead}>
        <span className={css.pvac}><IconUserOutlineRegular size={16} /></span>
        <div className={`${css.grow} ${css.col}`}>
          <InlineText
            as="h3"
            className={`${css.ptitle} ${css.trunc}`}
            value={role.name}
            ariaLabel={t('quick.role.name')}
            onCommit={(next) => {
              const clean = next.trim()
              if (clean !== '' && clean !== role.name) {
                void commands.updateRole(role.id, { name: clean }).then((outcome) => { onReport(outcome, t('role.updated', { name: clean })) })
              }
            }}
          />
          <span className={`${css.sub} ${css.trunc}`}>{t('peek.vacant')} · {teamDisplayName(team, t)}</span>
        </div>
      </div>
      <p className={css.note} role="status">{t('peek.vacant.note')}</p>
      <div className={css.propsHost}>
        <PropertyGrid>
          <PropertyRow label={t('peek.holder')}>
            <PersonPicker
              people={toPickerItems(candidates)}
              value={null}
              ariaLabel={t('peek.holder')}
              placeholder={candidates.length === 0 ? t('peek.holder.none') : t('peek.holder.choose')}
              emptyLabel={t('peek.holder.none')}
              agentBadgeLabel={t('agent')}
              size="sm"
              onChange={(holder) => { if (holder !== null) onAssign(holder) }}
            />
          </PropertyRow>
          <PropertyRow label={t('peek.team')}>
            <SelectMenu<string>
              quiet
              value={role.team}
              ariaLabel={t('peek.team')}
              options={model.teams.map(item => ({ id: item.id, label: teamDisplayName(item, t) }))}
              onChange={(nextTeam) => {
                if (nextTeam !== role.team) {
                  void commands.updateRole(role.id, { team: nextTeam }).then((outcome) => { onReport(outcome, t('role.updated', { name: role.name })) })
                }
              }}
            />
          </PropertyRow>
          <PropertyRow label={t('peek.purpose')}>{role.desc === '' ? <span className={css.dim}>{t('not.set')}</span> : role.desc}</PropertyRow>
        </PropertyGrid>
      </div>
    </div>
  )
}
