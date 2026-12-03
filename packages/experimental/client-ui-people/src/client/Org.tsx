/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Org & agents page: the chart, role table, and roster over the person, team, and role kinds. */
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Pencil, Plus } from 'lucide-react'
import {
  IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconClockOutlineRegular, IconListPenOutlineRegular, IconNetworkOutlineRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular, IconWarningTriangleOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import { Activity } from './Activity.tsx'
import { outcomeErrorText, type OrgApproval, type OrgController, type OrgModel, type Outcome } from './controller.ts'
import { InviteDialog, NewAgentDialog, PurgeDialog, QuickDialog, RestoreDialog, RetireDialog, RoleDialog, TeamsDialog } from './Dialogs.tsx'
import { GraphView } from './Graph.tsx'
import type { GraphNode } from './graph-layout.ts'
import { ROLE_PEEK_PREFIX } from './Peek.tsx'
import type { PeopleT } from './locales.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { AgentAvatar, ApprovalBanner, Avatar, Badge, Button, CollapsedSummary, Dropdown, EmptyState, ErrorState, I, IconButton, KeyHintBar, PageFrame, PageHeader, Segmented, Skeleton } = lab
const PencilIcon: lab.LabIcon = ({ size = 14 }) => <Pencil size={size} strokeWidth={1.5} aria-hidden="true" />

/** Event source that triggers opening the Invite dialog from another surface (such as SpaceSwitcher). */
export interface InviteTrigger {
  subscribe(listener: () => void): () => void
}

/** Services the registration injects. */
export interface OrgInjected {
  readonly commands: OrgController
  /** Show a person, agent, or vacant role (`role:<id>`) in the side peek. */
  readonly openPeek: (id: string) => void
  /** Active BCP 47 locale. */
  readonly locale?: string | undefined
  /** Opens Settings -> Models when no model provider is configured. */
  readonly openModelSettings?: (() => void) | undefined
  /** Navigate to the Inbox panel. */
  readonly openInbox?: (() => void) | undefined
  /** Subscribes to external requests to open the Invite dialog. */
  readonly inviteTrigger?: InviteTrigger | undefined
  /** Optional handler to launch Swarm collaboration for a team or agent selection. */
  readonly launchSwarm?: ((detail: { readonly mode: 'session' | 'observatory'; readonly teamId?: string; readonly agentIds?: readonly string[] }) => void) | undefined
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface OrgProps extends OrgInjected {
  readonly t: PeopleT
  readonly useModel: SnapshotSelectorHook<OrgModel>
}

type View = 'chart' | 'graph' | 'roles' | 'roster' | 'activity'
interface Filters { readonly team: string; readonly kind: string; readonly q: string }
type Presence = 'working' | 'thinking' | 'waiting' | 'blocked' | 'online' | 'idle' | 'none'

const presence = (person: PersonEntity): Presence => {
  if (person.status === 'invited') return 'none'
  if (person.kind === 'human') return person.state ?? 'online'
  if ((person.waiting?.length ?? 0) > 0) return 'waiting'
  return person.state ?? 'idle'
}
const avatarState = (state: Presence): 'online' | 'idle' | 'waiting' | 'working' | 'thinking' | 'blocked' | 'none' => state
const stateLabel = (t: PeopleT, state: Presence, person: PersonEntity): string => (person.paused === true ? t('state.paused') : state === 'none' ? '' : t(`state.${state}`))

/** One open Inbox item an agent waits on, with the person who answers it. */
interface Escalation { readonly id: string; readonly from: PersonEntity; readonly to: PersonEntity | undefined; readonly title: string; readonly at: number }

const escalationsOf = (people: readonly PersonEntity[], teams: readonly TeamEntity[], roles: readonly RoleEntity[]): Escalation[] => {
  const fallbackOwner = people.find(item => teams.some(team => team.owner === item.id)) ?? people.find(item => item.title !== undefined && item.kind === 'human')
  return people.flatMap((from) => {
    const team = teams.find(item => item.id === roles.find(role => role.id === from.roleId)?.team)
    const to = people.find(item => item.id === team?.owner) ?? fallbackOwner
    return (from.waiting ?? []).map(item => ({ id: item.id, from, to, title: item.title, at: item.at }))
  })
}

const ago = (t: PeopleT, at: number): string => {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60000))
  return minutes < 60 ? t('ago.min', { n: minutes }) : minutes < 1440 ? t('ago.hour', { n: Math.round(minutes / 60) }) : t('ago.day', { n: Math.round(minutes / 1440) })
}
const teamColor = (teams: readonly TeamEntity[], id: string): number => Math.max(0, teams.findIndex(team => team.id === id)) % 6

/** Loading placeholder with the page's own proportions. */
function OrgSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.cols} aria-busy="true" aria-label={label}>
      {[3, 3, 2, 2].map((count, column) => (
        <div key={column} className={css.colTeam}>
          <Skeleton h={14} w="55%" />
          {Array.from({ length: count }, (_, row) => <Skeleton key={row} h={64} r={12} />)}
        </div>
      ))}
    </div>
  )
}

interface ListProps {
  readonly t: PeopleT
  readonly people: readonly PersonEntity[]
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  readonly filters: Filters
  readonly escalations: readonly Escalation[]
  readonly approvals: readonly OrgApproval[]
  readonly selectedId: string | undefined
  readonly onAssign: (role: string, holder: string) => void
  readonly onOpen: (id: string) => void
  readonly onAddRole: (teamId: string) => void
  readonly onEditRole: (role: RoleEntity) => void
  readonly onPauseAgents: (ids: readonly string[]) => void
  readonly onRetireAgent: (agent: PersonEntity) => void
  readonly onRestoreAgent: (agent: PersonEntity) => void
  readonly onPurgeAgent: (agent: PersonEntity) => void
}

function AssignMenu({ t, options, onPick }: { readonly t: PeopleT; readonly options: readonly { readonly id: string; readonly person: PersonEntity | null; readonly text: string }[]; readonly onPick: (id: string) => void }): ReactNode {
  return (
    <Dropdown width={220} label={t('assign')} trigger={p => <Button size="xs" v="secondary" icon={IconUserOutlineRegular} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']}>{t('assign')}</Button>}>
      {close => (<>
        <div className={css.menuLabel}>{t('choose')}</div>
        {options.length > 0 ? options.map(option => (
          <button key={option.id} type="button" className={css.menuItem} role="menuitem" onClick={() => { onPick(option.id); close() }}>
            {option.person === null ? null : <Avatar kind={option.person.kind} name={option.text} size={20} />}<span className={css.grow}>{option.text}</span>
          </button>
        )) : <div className={css.caption} style={{ padding: '8px 8px 10px' }}>{t('assign.none')}</div>}
      </>)}
    </Dropdown>
  )
}

const matches = (query: string, ...texts: readonly string[]): boolean => query === '' || texts.some(text => text.toLowerCase().includes(query))

function Chart({ t, people, teams, roles, filters, escalations, approvals, onAssign, onOpen, onAddRole }: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const person = (id?: string): PersonEntity | undefined => people.find(item => item.id === id)
  const shown = teams.filter(team => filters.team === 'all' || team.id === filters.team)
  const vacant = roles.filter(role => role.holder === undefined)
  const free = people.filter(item => item.status !== 'retired' && item.roleId === undefined && item.title === undefined && (filters.kind === 'all' || item.kind === filters.kind) && matches(query, item.name))
  const owners = [...new Set(teams.map(team => team.owner))].map(person).filter((item): item is PersonEntity => item !== undefined)
  const topApproval = approvals[0]
  const approvalActor = topApproval === undefined ? undefined : person(topApproval.agent)
  const onKey = (event: KeyboardEvent<HTMLDivElement>): (void) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    const current = document.activeElement as HTMLElement | null
    if (current?.dataset.nav === undefined) return
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-nav]')]
    const box = current.getBoundingClientRect()
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const [dirX, dirY]: readonly [number, number] = event.key === 'ArrowLeft' ? [-1, 0] : event.key === 'ArrowRight' ? [1, 0] : event.key === 'ArrowUp' ? [0, -1] : [0, 1]
    let best: HTMLElement | undefined
    let score = Infinity
    for (const el of all) {
      if (el === current) continue
      const r = el.getBoundingClientRect()
      const dx = r.left + r.width / 2 - cx
      const dy = r.top + r.height / 2 - cy
      const along = dx * dirX + dy * dirY
      if (along <= 4) continue
      const next = along + (Math.abs(dx * dirY) + Math.abs(dy * dirX)) * 2.4
      if (next < score) { score = next; best = el }
    }
    if (best !== undefined) { event.preventDefault(); best.focus() }
  }
  return (
    <div className={css.chart} onKeyDown={onKey}>
      {topApproval !== undefined && (
        <ApprovalBanner
          actor={{ name: approvalActor?.name ?? topApproval.agent, avatar: <AgentAvatar live agentId={topApproval.agent} name={approvalActor?.name ?? topApproval.agent} size={20} /> }}
          text={topApproval.title}
          itemId={topApproval.id}
        />
      )}
      <section className={css.owners} aria-label={t('owners')}>
        <div className={css.ownerNodes}>
          <div className={`${css.caption} ${css.sect}`}>{t('owners')}</div>
          <div className={css.ownerRow}>
            {owners.map((owner) => {
              const owned = teams.filter(team => team.owner === owner.id).map(team => team.name).join(t('list.sep'))
              const waitingCount = escalations.filter(item => item.to?.id === owner.id).length
              return (
                <button key={owner.id} type="button" className={css.onode} data-nav="1" onClick={() => { onOpen(owner.id) }}>
                  <Avatar kind="human" name={owner.name} size={32} state="online" />
                  <span className={css.col}><span className={css.name}>{owner.name}</span><span className={`${css.caption} ${css.trunc}`}>{owned}</span></span>
                  {waitingCount > 0 && <Badge v="warning">{t('owner.waiting', { n: waitingCount })}</Badge>}
                </button>
              )
            })}
          </div>
        </div>
        {escalations.length > 0 && (
          <div className={css.ownerEsc}>
            <CollapsedSummary pageKey="org.waiting" label={<span className={css.line}><I icon={IconWarningTriangleOutlineRegular} size={14} />{t('esc.title', { n: escalations.length })}</span>}
              state={[...new Set(escalations.map(item => item.from.name))].join(t('list.sep'))}>
              <div className={css.col} style={{ gap: 2 }}>
                {escalations.map(item => (
                  <button key={item.id} type="button" className={css.escRow} data-nav="1" onClick={() => { onOpen(item.from.id) }}>
                    {item.from.kind === 'agent' ? <AgentAvatar live agentId={item.from.id} name={item.from.name} size={20} /> : <Avatar kind="human" name={item.from.name} size={20} />}
                    <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.to === undefined ? t('esc.row.solo', { from: item.from.name, title: item.title }) : t('esc.row', { from: item.from.name, to: item.to.name, title: item.title })}</span>
                    <span className={`${css.caption} ${css.tnum}`}>{ago(t, item.at)}</span><I icon={IconChevronRightOutlineRegular} size={12} />
                  </button>
                ))}
              </div>
            </CollapsedSummary>
          </div>
        )}
      </section>
      <div className={css.cols}>
        {shown.map((team) => {
          const owner = person(team.owner)
          const rows = roles.filter(role => role.team === team.id).filter((role) => {
            const holder = person(role.holder)
            if (filters.kind !== 'all' && holder !== undefined && holder.kind !== filters.kind) return false
            return matches(query, role.name, holder?.name ?? '', team.name)
          })
          return (
            <section key={team.id} className={css.colTeam} aria-label={team.name}>
              <header className={css.colHead}>
                <span className={css.tdot} data-cat={teamColor(teams, team.id)} /><h3 className={`${css.name} ${css.grow} ${css.trunc}`}>{team.name}</h3><span className={`${css.caption} ${css.tnum}`}>{rows.length}</span>
              </header>
              {owner !== undefined && <div className={`${css.caption} ${css.coord}`}><Avatar kind="human" name={owner.name} size={16} />{t('coordinator')} · {owner.name}</div>}
              {rows.map((role) => {
                const holder = person(role.holder)
                if (holder === undefined) {
                  return (
                    <div key={role.id} className={css.ocard} data-vacant>
                      <button type="button" className={css.ocardMain} data-nav="1" aria-label={`${role.name} · ${t('vacant')}`} onClick={() => { onOpen(`${ROLE_PEEK_PREFIX}${role.id}`) }}>
                        <span className={`${css.caption} ${css.trunc}`}>{role.name}</span>
                        <span className={css.line}><span className={css.vacAv}><I icon={IconUserOutlineRegular} size={14} /></span><span className={`${css.name} ${css.dim} ${css.grow}`}>{t('vacant')}</span></span>
                      </button>
                      <span className={css.ocardAct}><AssignMenu t={t} options={free.map(item => ({ id: item.id, person: item, text: item.name }))} onPick={(id) => { onAssign(role.id, id) }} /></span>
                    </div>
                  )
                }
                const holderState = presence(holder)
                return (
                  <div key={role.id} className={css.ocard}>
                    <button type="button" className={css.ocardMain} data-nav="1" aria-label={`${holder.name}, ${role.name}`} onClick={() => { onOpen(holder.id) }}>
                      <span className={`${css.caption} ${css.trunc}`}>{role.name}</span>
                      <span className={css.line}>
                        {holder.kind === 'agent' ? <AgentAvatar live agentId={holder.id} name={holder.name} size={28} /> : <Avatar kind="human" name={holder.name} size={28} state={avatarState(holderState)} />}
                        <span className={`${css.name} ${css.grow} ${css.trunc}`}>{holder.name}</span>
                        <span className={`${css.caption} ${css.trunc} ${css.st}`}>{holder.kind === 'agent' ? stateLabel(t, holderState, holder) : ''}</span>
                      </span>
                    </button>
                  </div>
                )
              })}
              {rows.length === 0 && <div className={css.caption} style={{ padding: '4px 2px' }}>{t('roles.none')}</div>}
              <button type="button" className={css.addRoleBtn} onClick={() => { onAddRole(team.id) }}><Plus size={12} />{t('add.role')}</button>
            </section>
          )
        })}
        {filters.team === 'all' && (
          <section className={css.colTeam} data-un aria-label={t('unassigned')}>
            <header className={css.colHead}><span className={css.tdot} data-un /><h3 className={`${css.name} ${css.dim} ${css.grow}`}>{t('unassigned')}</h3><span className={`${css.caption} ${css.tnum}`}>{free.length}</span></header>
            <div className={css.caption} style={{ marginTop: -4, marginBottom: 2 }}>{t('unassigned.hint')}</div>
            {free.map((item) => {
              const itemState = presence(item)
              return (
                <div key={item.id} className={css.ocard} data-un>
                  <button type="button" className={css.ocardMain} data-nav="1" aria-label={item.name} onClick={() => { onOpen(item.id) }}>
                    <span className={`${css.caption} ${css.trunc}`}>{item.status === 'invited' ? t('invited.pending') : item.kind === 'agent' ? t('agent') : t('member')}</span>
                    <span className={css.line}>
                      {item.kind === 'agent' ? <AgentAvatar live agentId={item.id} name={item.name} size={28} /> : <Avatar kind="human" name={item.name} size={28} state={avatarState(itemState)} />}
                      <span className={`${css.name} ${css.grow} ${css.trunc}`}>{item.name}</span>
                      <span className={css.caption}>{item.kind === 'agent' ? stateLabel(t, itemState, item) : ''}</span>
                    </span>
                  </button>
                  {vacant.length > 0 && <span className={css.ocardAct}><AssignMenu t={t} options={vacant.map(role => ({ id: role.id, person: null, text: `${role.name} · ${teams.find(team => team.id === role.team)?.name ?? ''}` }))} onPick={(roleId) => { onAssign(roleId, item.id) }} /></span>}
                </div>
              )
            })}
            {free.length === 0 && <div className={css.caption} style={{ padding: '4px 2px' }}>{t('unassigned.empty')}</div>}
          </section>
        )}
      </div>
    </div>
  )
}

function Roles({ t, people, teams, roles, filters, selectedId, onAssign, onOpen, onEditRole }: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const rows = roles.filter(role => filters.team === 'all' || role.team === filters.team)
    .map(role => ({ role, holder: people.find(item => item.id === role.holder), team: teams.find(item => item.id === role.team) }))
    .filter(({ holder }) => filters.kind === 'all' || holder === undefined || holder.kind === filters.kind)
    .filter(({ role, holder, team }) => matches(query, role.name, holder?.name ?? '', team?.name ?? ''))
  return (
    <div className={css.tblWrap}>
      <table className={css.tbl}>
        <thead><tr><th style={{ paddingLeft: 12 }}>{t('role')}</th><th>{t('team')}</th><th>{t('holder')}</th><th>{t('status')}</th><th>{t('coordinator')}</th><th style={{ width: 120 }} /></tr></thead>
        <tbody>
          {rows.map(({ role, holder, team }) => {
            const owner = people.find(item => item.id === team?.owner)
            const rowTarget = holder === undefined ? `${ROLE_PEEK_PREFIX}${role.id}` : holder.id
            const holderState = holder === undefined ? 'none' : presence(holder)
            return (
              <tr key={role.id} className={css.trow} data-sel={selectedId === rowTarget || undefined} onClick={() => { onOpen(rowTarget) }}>
                <td style={{ paddingLeft: 12 }}><button type="button" className={css.linkBtn} onClick={(e) => { e.stopPropagation(); onOpen(rowTarget) }}><span className={css.name}>{role.name}</span></button></td>
                <td><span className={css.line}><span className={css.tdot} data-cat={teamColor(teams, role.team)} />{team?.name}</span></td>
                <td>{holder === undefined ? <span className={css.dim}>—</span> : <span className={css.line}>{holder.kind === 'agent' ? <AgentAvatar agentId={holder.id} name={holder.name} size={20} /> : <Avatar kind="human" name={holder.name} size={20} state={avatarState(holderState)} />}<span className={css.name}>{holder.name}</span>{holder.kind === 'agent' && holder.model !== undefined && <Badge v="outline">{holder.model}</Badge>}</span>}</td>
                <td>{holder === undefined ? <Badge v="outline">{t('vacant')}</Badge> : <Badge dot={holder.kind === 'human' ? 'success' : holderState === 'waiting' || holderState === 'blocked' ? 'warning' : 'neutral'} v={holder.kind === 'human' ? 'success' : holderState === 'waiting' || holderState === 'blocked' ? 'warning' : undefined}>{stateLabel(t, holderState, holder) || t('state.online')}</Badge>}</td>
                <td>{owner === undefined ? null : <span className={css.line}><Avatar kind="human" name={owner.name} size={20} />{owner.name}</span>}</td>
                <td style={{ textAlign: 'right' }} onClick={(e) => { e.stopPropagation() }}>
                  <span className={css.rowAct}>
                    {holder === undefined && <AssignMenu t={t} options={people.filter(item => item.status !== 'retired' && item.roleId === undefined && item.title === undefined).map(item => ({ id: item.id, person: item, text: item.name }))} onPick={(id) => { onAssign(role.id, id) }} />}
                    <IconButton icon={PencilIcon} size="xs" label={t('role.edit')} onClick={() => { onEditRole(role) }} />
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && <div className={`${css.caption} ${css.emptyRow}`}>{t('roles.none')}</div>}
    </div>
  )
}

function Roster({ t, people, teams, roles, filters, onOpen, onPauseAgents, onRetireAgent, onRestoreAgent, onPurgeAgent }: ListProps): ReactNode {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const query = filters.q.trim().toLowerCase()
  const list = people.filter(item => item.status !== 'retired' && (filters.kind === 'all' || item.kind === filters.kind) && matches(query, item.name))
    .filter((item) => { const role = roles.find(row => row.id === item.roleId); return filters.team === 'all' || role?.team === filters.team || (item.title !== undefined && teams.some(team => team.owner === item.id && team.id === filters.team)) })
  const retired = people.filter(item => item.status === 'retired')
  const groups: [string, PersonEntity[]][] = [
    [t('owners'), list.filter(item => item.title !== undefined)],
    [t('people'), list.filter(item => item.title === undefined && item.kind === 'human')],
    [t('agents'), list.filter(item => item.kind === 'agent')],
  ]
  const toggleAgent = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const selectedAgents = people.filter(item => item.kind === 'agent' && selected.has(item.id))
  return (
    <div className={css.roster}>
      {groups.filter(([, rows]) => rows.length > 0).map(([label, rows]) => (
        <section key={label}>
          <div className={`${css.caption} ${css.rosterHead}`}>{label}<span className={css.tnum}>{rows.length}</span></div>
          <div className={css.list}>
            {rows.map((item) => {
              const role = roles.find(row => row.id === item.roleId)
              const team = teams.find(row => row.id === role?.team)
              const itemState = presence(item)
              return (
                <div key={item.id} className={css.lrow}>
                  {item.kind === 'agent' && (
                    <input type="checkbox" aria-label={t('roster.select', { name: item.name })} checked={selected.has(item.id)} onChange={() => { toggleAgent(item.id) }} />
                  )}
                  <button type="button" className={`${css.line} ${css.grow}`} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', color: 'inherit', font: 'inherit' }} onClick={() => { onOpen(item.id) }}>
                    {item.kind === 'agent' ? <AgentAvatar agentId={item.id} name={item.name} size={28} /> : <Avatar kind="human" name={item.name} size={28} state={avatarState(itemState)} />}
                    <span className={`${css.name} ${css.trunc}`} style={{ width: 150 }}>{item.name}</span>
                    <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.title ?? (role === undefined ? <span className={css.dim}>{item.status === 'invited' ? t('invited.roster') : t('role.none')}</span> : `${role.name} · ${team?.name ?? ''}`)}</span>
                    {item.kind === 'agent' && item.model !== undefined && <Badge v="outline">{item.model}</Badge>}
                    <span className={`${css.caption} ${css.stCol}`}>{stateLabel(t, itemState, item)}</span>
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      ))}
      {retired.length > 0 && (
        <section>
          <div className={`${css.caption} ${css.rosterHead}`}>{t('retired')}<span className={css.tnum}>{retired.length}</span></div>
          <div className={css.list}>
            {retired.map(item => (
              <div key={item.id} className={css.lrow} style={{ opacity: 0.85 }}>
                <button type="button" className={`${css.line} ${css.grow}`} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', color: 'inherit', font: 'inherit' }} onClick={() => { onOpen(item.id) }}>
                  {item.kind === 'agent' ? <AgentAvatar agentId={item.id} name={item.name} size={28} /> : <Avatar kind="human" name={item.name} size={28} />}
                  <span className={`${css.name} ${css.trunc}`} style={{ width: 150 }}>{item.name}</span>
                  <span className={`${css.dim} ${css.grow}`}>{t('retired.note')}</span>
                </button>
                <Button size="xs" v="ghost" onClick={() => { onRestoreAgent(item) }}>{t('restore')}</Button>
                <Button size="xs" v="ghost" onClick={() => { onPurgeAgent(item) }}>{t('delete.forever')}</Button>
              </div>
            ))}
          </div>
        </section>
      )}
      {list.length === 0 && <div className={`${css.sub} ${css.emptyRow}`}>{t('members.none')}</div>}
      {selectedAgents.length > 0 && (
        <div className={css.ogBulk} role="toolbar" aria-label={t('roster.selected', { n: selectedAgents.length })}>
          <span className={`${css.name} ${css.tnum}`}>{t('roster.selected', { n: selectedAgents.length })}</span>
          <Button size="xs" v="secondary" onClick={() => { onPauseAgents(selectedAgents.map(a => a.id)); setSelected(new Set()) }}>{t('roster.pause')}</Button>
          <Button size="xs" v="ghost" onClick={() => { const first = selectedAgents[0]; if (first !== undefined) onRetireAgent(first); setSelected(new Set()) }}>{t('retire')}</Button>
          <Button size="xs" v="ghost" onClick={() => { setSelected(new Set()) }}>{t('roster.clear')}</Button>
        </div>
      )}
    </div>
  )
}

/**
 * Org & agents page.
 * @param props - copy, the model hook, and the commands.
 * @returns the page.
 */
export function Org({ t, useModel, commands, openPeek, locale, openModelSettings, openInbox, inviteTrigger, launchSwarm }: OrgProps): ReactNode {
  const model = useModel(state => state)
  const [view, setView] = useState<View>('chart')
  const [filters, setFilters] = useState<Filters>({ team: 'all', kind: 'all', q: '' })
  const [creating, setCreating] = useState<'agent' | 'role' | 'team' | 'invite' | 'teams' | null>(null)
  const [roleDefaultTeam, setRoleDefaultTeam] = useState<string | undefined>()
  const [editRole, setEditRole] = useState<RoleEntity | null>(null)
  const [retireTarget, setRetireTarget] = useState<PersonEntity | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<PersonEntity | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<PersonEntity | null>(null)
  const [peekId, setPeekId] = useState<string | undefined>()
  const [notice, setNotice] = useState<{ readonly text: string; readonly tone: 'success' | 'danger'; readonly undo?: (() => Promise<Outcome>) | undefined } | null>(null)
  useEffect(() => inviteTrigger?.subscribe(() => { setCreating('invite') }), [inviteTrigger])
  const { people, teams, roles } = model
  const filtered = filters.team !== 'all' || filters.kind !== 'all' || filters.q !== ''
  const active = useMemo(() => people.filter(item => item.status !== 'retired'), [people])
  const counts = { agents: active.filter(item => item.kind === 'agent').length, people: active.filter(item => item.kind === 'human').length, vacant: roles.filter(role => role.holder === undefined).length, free: active.filter(item => item.roleId === undefined && item.title === undefined).length }
  const empty = model.status === 'ready' && teams.length === 0 && active.length === 0
  const report = (outcome: Outcome, done: string): (void) => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
  }
  const handleOpen = (id: string): void => { setPeekId(id); openPeek(id) }
  const assign = (role: string, holder: string): (void) => { void commands.assign(role, holder).then((outcome) => { report(outcome, t('assigned')) }) }
  const pauseAgents = (ids: readonly string[]): void => {
    void Promise.all(ids.map(id => commands.updateAgent(id, { paused: true }))).then((outcomes) => {
      const succeeded = outcomes.filter(outcome => outcome.ok).length
      const failed = outcomes.length - succeeded
      if (failed === 0) {
        const first = outcomes[0]
        if (first !== undefined) report(first, t('roster.paused', { n: succeeded }))
      } else if (succeeded === 0) {
        const firstErr = outcomes.find((outcome): outcome is Extract<Outcome, { readonly ok: false }> => !outcome.ok)
        if (firstErr !== undefined) report(firstErr, '')
      } else {
        setNotice({ text: t('roster.paused.partial', { ok: succeeded, failed }), tone: 'danger' })
      }
    })
  }
  const clear = (): (void) => { setFilters({ team: 'all', kind: 'all', q: '' }) }
  const teamLabel = filters.team === 'all' ? t('teams.all') : teams.find(team => team.id === filters.team)?.name ?? t('team')
  const kindLabel = filters.kind === 'all' ? t('kind.all') : filters.kind === 'human' ? t('people') : t('agents')
  const lists: ListProps = {
    t, people, teams, roles, filters,
    escalations: escalationsOf(active, teams, roles),
    approvals: model.approvals ?? [],
    selectedId: peekId,
    onAssign: assign,
    onOpen: handleOpen,
    onAddRole: (teamId) => { setRoleDefaultTeam(teamId); setCreating('role') },
    onEditRole: setEditRole,
    onPauseAgents: pauseAgents,
    onRetireAgent: setRetireTarget,
    onRestoreAgent: setRestoreTarget,
    onPurgeAgent: setPurgeTarget,
  }
  const items = [
    { id: 'chart' as const, label: t('view.chart'), icon: IconNetworkOutlineRegular },
    { id: 'graph' as const, label: t('view.graph'), icon: IconBranchOutlineRegular },
    { id: 'roles' as const, label: t('view.roles'), icon: IconListPenOutlineRegular },
    { id: 'roster' as const, label: t('view.roster'), icon: IconUsersOutlineRegular },
    { id: 'activity' as const, label: t('view.activity'), icon: IconClockOutlineRegular },
  ]
  const dimGraphNode = (node: GraphNode): boolean => {
    const q = filters.q.trim().toLowerCase()
    if (filters.team !== 'all' && node.team !== undefined && node.team !== filters.team) return true
    if (filters.kind !== 'all') {
      if (node.kind === 'person' && filters.kind !== 'human') return true
      if (node.kind === 'agent' && filters.kind !== 'agent') return true
    }
    if (q !== '' && !node.label.toLowerCase().includes(q)) return true
    return false
  }
  const none = filtered && view === 'chart' && !roles.some(role => matches(filters.q.trim().toLowerCase(), role.name)) && free(active, filters).length === 0
  let body: ReactNode
  if (model.status === 'error') body = <ErrorState title={t('error.title')} desc={t('error.desc')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <OrgSkeleton label={t('loading')} />
  else if (empty) body = <EmptyState icon={IconNetworkOutlineRegular} title={t('empty.title')} desc={t('empty.desc')} />
  else if (view === 'activity') body = <Activity t={t} commands={commands} people={people} locale={locale} openInbox={openInbox} />
  else if (none) body = <EmptyState icon={IconSearchOutlineRegular} title={t('nomatch.title')} desc={t('nomatch.desc')} action={<Button onClick={clear}>{t('clear.filters')}</Button>} />
  else if (view === 'graph') body = <GraphView t={t} workspace={t('graph.space')} people={active} roles={roles} teams={teams} selected={peekId} onOpen={handleOpen} dim={dimGraphNode} />
  else body = view === 'chart' ? <Chart {...lists} /> : view === 'roles' ? <Roles {...lists} /> : <Roster {...lists} />
  const dispatchOrgSwarm = (): void => {
    const detail = {
      mode: 'session' as const,
      ...filters.team === 'all' ? {} : { teamId: filters.team },
    }
    if (launchSwarm !== undefined) {
      launchSwarm(detail)
      return
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dsh:launch-org-swarm', { detail }))
    }
  }
  const newMenu = (
    <div className={css.headActions}>
      <Button v="secondary" icon={IconNetworkOutlineRegular} onClick={dispatchOrgSwarm}>{t('swarm.launch')}</Button>
      <Dropdown align="end" width={208} label={t('new')} trigger={p => <Button v="primary" icon={IconPlusOutlineRegular} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']}>{t('new')}<I icon={IconChevronDownOutlineRegular} size={12} /></Button>}>
        {close => (<>
          {(['agent', 'role', 'team', 'invite'] as const).map(entry => <button key={entry} type="button" className={css.menuItem} role="menuitem" onClick={() => { setRoleDefaultTeam(undefined); setCreating(entry); close() }}>{t(`new.${entry}`)}</button>)}
          <button type="button" className={css.menuItem} role="menuitem" onClick={() => { setCreating('teams'); close() }}>{t('manage.teams')}</button>
        </>)}
      </Dropdown>
    </div>
  )
  return (
    <PageFrame width="work" style={{ boxSizing: 'border-box', height: '100%' }}>
      <div className={css.page}>
        <PageHeader
          title={t('title')}
          desc={empty ? t('subtitle.empty') : t('subtitle', { teams: teams.length, agents: counts.agents, people: counts.people, vacant: counts.vacant, free: counts.free })}
          actions={newMenu}
        />
        {!model.online && <div className={css.banner} role="status">{t('offline')}</div>}
        <div className={css.bar} role="toolbar" aria-label={t('toolbar')}>
          {view !== 'activity' && <label className={css.search}><I icon={IconSearchOutlineRegular} /><input value={filters.q} onChange={(event) => { setFilters({ ...filters, q: event.target.value }) }} placeholder={t('search.placeholder')} aria-label={t('search')} /></label>}
          {view !== 'activity' && <><Dropdown width={216} label={t('team')} trigger={p => <button type="button" className={css.chipM} data-on={filters.team !== 'all'} ref={p.ref} onClick={p.onClick} aria-haspopup="menu" aria-expanded={p['aria-expanded']}>{teamLabel}<I icon={IconChevronDownOutlineRegular} size={12} /></button>}>
            {close => (<>
              <div className={css.menuLabel}>{t('team')}</div>
              <button type="button" className={css.menuItem} role="menuitemradio" aria-checked={filters.team === 'all'} onClick={() => { setFilters({ ...filters, team: 'all' }); close() }}><span className={css.grow}>{t('teams.all')}</span></button>
              {teams.map(team => <button key={team.id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={filters.team === team.id} onClick={() => { setFilters({ ...filters, team: team.id }); close() }}><span className={css.tdot} data-cat={teamColor(teams, team.id)} /><span className={css.grow}>{team.name}</span></button>)}
            </>)}
          </Dropdown>
          <Dropdown width={176} label={t('kind')} trigger={p => <button type="button" className={css.chipM} data-on={filters.kind !== 'all'} ref={p.ref} onClick={p.onClick} aria-haspopup="menu" aria-expanded={p['aria-expanded']}>{kindLabel}<I icon={IconChevronDownOutlineRegular} size={12} /></button>}>
            {close => (<>
              <div className={css.menuLabel}>{t('kind')}</div>
              {([['all', t('kind.all')], ['human', t('people')], ['agent', t('agents')]] as const).map(([id, label]) => <button key={id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={filters.kind === id} onClick={() => { setFilters({ ...filters, kind: id }); close() }}><span className={css.grow}>{label}</span></button>)}
            </>)}
          </Dropdown>
          {filtered && <Button size="sm" v="ghost" onClick={clear}>{t('clear')}</Button>}</>}
          <span className={css.grow} />
          <Segmented collapse value={view} onChange={setView} items={items} />
        </div>
        <div className={css.body} data-view={view}>{body}</div>
        {view !== 'activity' && (
          <div className={css.pageFooter}>
            <KeyHintBar hints={[{ keys: ['↑', '↓', '←', '→'], label: t('hint.navigate') }, { keys: ['↵'], label: t('hint.open') }]} />
          </div>
        )}
      </div>
      {creating === 'agent' && (
        <NewAgentDialog
          t={t}
          roles={roles.filter(role => role.holder === undefined)}
          teams={teams}
          modelOptions={model.modelOptions ?? []}
          defaultModel={model.defaultModel ?? model.modelOptions?.[0]?.id}
          openModelSettings={openModelSettings}
          commands={commands}
          onClose={() => { setCreating(null) }}
          onDone={(outcome, name) => { report(outcome, t('created.done', { name })) }}
        />
      )}
      {(creating === 'role' || creating === 'team') && <QuickDialog t={t} kind={creating} teams={teams} roles={roles} people={active} {...(roleDefaultTeam !== undefined ? { defaultTeam: roleDefaultTeam } : filters.team === 'all' ? {} : { defaultTeam: filters.team })} commands={commands} onClose={() => { setCreating(null); setRoleDefaultTeam(undefined) }}
        onDone={(outcome, name) => { report(outcome, t(`${creating}.created`, { name })) }} />}
      {creating === 'invite' && <InviteDialog t={t} known={new Set(people.flatMap(item => item.email === undefined ? [] : [item.email.toLowerCase()]))} commands={commands} onClose={() => { setCreating(null) }}
        onDone={(outcome) => { report(outcome, t('invite.created')) }} />}
      {creating === 'teams' && <TeamsDialog t={t} teams={teams} people={active} commands={commands} onClose={() => { setCreating(null) }} onDone={report} />}
      {editRole !== null && <RoleDialog t={t} role={editRole} teams={teams} roles={roles} commands={commands} onClose={() => { setEditRole(null) }} onDone={report} />}
      {retireTarget !== null && <RetireDialog t={t} agent={retireTarget} receivers={people.filter(row => row.status === 'active' && row.id !== retireTarget.id)} commands={commands} onClose={() => { setRetireTarget(null) }} onDone={(outcome, name) => { report(outcome, t('retired.done', { name })) }} />}
      {restoreTarget !== null && <RestoreDialog t={t} agent={restoreTarget} commands={commands} onClose={() => { setRestoreTarget(null) }} onDone={(outcome, name) => { report(outcome, t('restored.done', { name })) }} />}
      {purgeTarget !== null && <PurgeDialog t={t} agent={purgeTarget} commands={commands} onClose={() => { setPurgeTarget(null) }} onDone={(outcome, name) => { report(outcome, t('forever.done', { name })) }} />}
      {notice !== null && (
        <Toast
          text={notice.text}
          {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
          {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }}
          onDone={() => { setNotice(null) }}
        />
      )}
    </PageFrame>
  )
}

function free(active: readonly PersonEntity[], filters: Filters): PersonEntity[] {
  return active.filter(item => item.roleId === undefined && item.title === undefined && (filters.kind === 'all' || item.kind === filters.kind) && matches(filters.q.trim().toLowerCase(), item.name))
}
