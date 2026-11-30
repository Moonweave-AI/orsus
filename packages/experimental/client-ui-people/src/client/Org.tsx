/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Org & agents page: the chart, role table, and roster over the person, team, and role kinds. */
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconClockOutlineRegular, IconListPenOutlineRegular, IconNetworkOutlineRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular, IconWarningTriangleOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import { Activity } from './Activity.tsx'
import type { OrgController, OrgModel, Outcome } from './controller.ts'
import { InviteDialog, NewAgentDialog, QuickDialog } from './Dialogs.tsx'
import { GraphView } from './Graph.tsx'
import { ROLE_PEEK_PREFIX } from './Peek.tsx'
import type { PeopleT } from './locales.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { Avatar, Badge, Button, CollapsedSummary, Dropdown, EmptyState, ErrorState, I, PageFrame, PageHeader, Segmented, Skeleton } = lab

/** Services the registration injects. */
export interface OrgInjected {
  readonly commands: OrgController
  /** Show a person, agent, or vacant role (`role:<id>`) in the side peek. */
  readonly openPeek: (id: string) => void
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface OrgProps extends OrgInjected {
  readonly t: PeopleT
  readonly useModel: SnapshotSelectorHook<OrgModel>
}

type View = 'chart' | 'graph' | 'roles' | 'roster' | 'activity'
interface Filters { readonly team: string; readonly kind: string; readonly q: string }
type Presence = 'online' | 'idle' | 'waiting' | 'none'

const presence = (person: PersonEntity): Presence => (person.status === 'invited' ? 'none' : person.kind === 'human' ? 'online' : (person.waiting?.length ?? 0) > 0 ? 'waiting' : 'idle')
const stateLabel = (t: PeopleT, state: Presence, person: PersonEntity): string => (person.paused === true ? t('state.paused') : state === 'none' ? '' : t(`state.${state}`))

/** One open Inbox item an agent waits on, with the person who answers it. */
interface Escalation { readonly id: string; readonly from: PersonEntity; readonly to: PersonEntity | undefined; readonly title: string; readonly at: number }

const escalationsOf = (people: readonly PersonEntity[], teams: readonly TeamEntity[], roles: readonly RoleEntity[]): Escalation[] => people.flatMap((from) => {
  const team = teams.find(item => item.id === roles.find(role => role.id === from.roleId)?.team)
  const to = people.find(item => item.id === team?.owner)
  return (from.waiting ?? []).map(item => ({ id: item.id, from, to, title: item.title, at: item.at }))
})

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
  readonly onAssign: (role: string, holder: string) => void
  readonly onOpen: (id: string) => void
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

function Chart({ t, people, teams, roles, filters, escalations, onAssign, onOpen }: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const person = (id?: string): PersonEntity | undefined => people.find(item => item.id === id)
  const shown = teams.filter(team => filters.team === 'all' || team.id === filters.team)
  const vacant = roles.filter(role => role.holder === undefined)
  const free = people.filter(item => item.status !== 'retired' && item.roleId === undefined && item.title === undefined && (filters.kind === 'all' || item.kind === filters.kind) && matches(query, item.name))
  const owners = [...new Set(teams.map(team => team.owner))].map(person).filter((item): item is PersonEntity => item !== undefined)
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
      <section className={css.owners} aria-label={t('owners')}>
        <div className={css.ownerNodes}>
          <div className={`${css.caption} ${css.sect}`}>{t('owners')}</div>
          <div className={css.ownerRow}>
            {owners.map((owner) => {
              const owned = teams.filter(team => team.owner === owner.id).map(team => team.name).join(t('list.sep'))
              return (
                <button key={owner.id} type="button" className={css.onode} data-nav="1" onClick={() => { onOpen(owner.id) }}>
                  <Avatar kind="human" name={owner.name} size={32} state="online" />
                  <span className={css.col}><span className={css.name}>{owner.name}</span><span className={`${css.caption} ${css.trunc}`}>{owned}</span></span>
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
                    <Avatar kind={item.from.kind} name={item.from.name} size={20} />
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
                return (
                  <div key={role.id} className={css.ocard}>
                    <button type="button" className={css.ocardMain} data-nav="1" aria-label={`${holder.name}, ${role.name}`} onClick={() => { onOpen(holder.id) }}>
                      <span className={`${css.caption} ${css.trunc}`}>{role.name}</span>
                      <span className={css.line}><Avatar kind={holder.kind} name={holder.name} size={28} state={presence(holder)} /><span className={`${css.name} ${css.grow} ${css.trunc}`}>{holder.name}</span><span className={`${css.caption} ${css.trunc} ${css.st}`}>{holder.kind === 'agent' ? stateLabel(t, presence(holder), holder) : ''}</span></span>
                    </button>
                  </div>
                )
              })}
              {rows.length === 0 && <div className={css.caption} style={{ padding: '4px 2px' }}>{t('roles.none')}</div>}
            </section>
          )
        })}
        {filters.team === 'all' && (
          <section className={css.colTeam} data-un aria-label={t('unassigned')}>
            <header className={css.colHead}><span className={css.tdot} data-un /><h3 className={`${css.name} ${css.dim} ${css.grow}`}>{t('unassigned')}</h3><span className={`${css.caption} ${css.tnum}`}>{free.length}</span></header>
            <div className={css.caption} style={{ marginTop: -4, marginBottom: 2 }}>{t('unassigned.hint')}</div>
            {free.map(item => (
              <div key={item.id} className={css.ocard} data-un>
                <button type="button" className={css.ocardMain} data-nav="1" aria-label={item.name} onClick={() => { onOpen(item.id) }}>
                  <span className={`${css.caption} ${css.trunc}`}>{item.status === 'invited' ? t('invited.pending') : item.kind === 'agent' ? t('agent') : t('member')}</span>
                  <span className={css.line}><Avatar kind={item.kind} name={item.name} size={28} state={presence(item)} /><span className={`${css.name} ${css.grow} ${css.trunc}`}>{item.name}</span><span className={css.caption}>{item.kind === 'agent' ? stateLabel(t, presence(item), item) : ''}</span></span>
                </button>
                {vacant.length > 0 && <span className={css.ocardAct}><AssignMenu t={t} options={vacant.map(role => ({ id: role.id, person: null, text: `${role.name} · ${teams.find(team => team.id === role.team)?.name ?? ''}` }))} onPick={(roleId) => { onAssign(roleId, item.id) }} /></span>}
              </div>
            ))}
            {free.length === 0 && <div className={css.caption} style={{ padding: '4px 2px' }}>{t('unassigned.empty')}</div>}
          </section>
        )}
      </div>
    </div>
  )
}

function Roles({ t, people, teams, roles, filters, onAssign, onOpen }: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const rows = roles.filter(role => filters.team === 'all' || role.team === filters.team)
    .map(role => ({ role, holder: people.find(item => item.id === role.holder), team: teams.find(item => item.id === role.team) }))
    .filter(({ holder }) => filters.kind === 'all' || holder === undefined || holder.kind === filters.kind)
    .filter(({ role, holder, team }) => matches(query, role.name, holder?.name ?? '', team?.name ?? ''))
  return (
    <div className={css.tblWrap}>
      <table className={css.tbl}>
        <thead><tr><th style={{ paddingLeft: 12 }}>{t('role')}</th><th>{t('team')}</th><th>{t('holder')}</th><th>{t('status')}</th><th>{t('coordinator')}</th><th style={{ width: 96 }} /></tr></thead>
        <tbody>
          {rows.map(({ role, holder, team }) => {
            const owner = people.find(item => item.id === team?.owner)
            return (
              <tr key={role.id} className={css.trow}>
                <td style={{ paddingLeft: 12 }}><button type="button" className={css.linkBtn} onClick={() => { onOpen(holder === undefined ? `${ROLE_PEEK_PREFIX}${role.id}` : holder.id) }}><span className={css.name}>{role.name}</span></button></td>
                <td><span className={css.line}><span className={css.tdot} data-cat={teamColor(teams, role.team)} />{team?.name}</span></td>
                <td>{holder === undefined ? <span className={css.dim}>—</span> : <span className={css.line}><Avatar kind={holder.kind} name={holder.name} size={20} state={presence(holder)} /><span className={css.name}>{holder.name}</span>{holder.kind === 'agent' && holder.model !== undefined && <Badge v="outline">{holder.model}</Badge>}</span>}</td>
                <td>{holder === undefined ? <Badge v="outline">{t('vacant')}</Badge> : <Badge dot={holder.kind === 'human' ? 'success' : 'neutral'} v={holder.kind === 'human' ? 'success' : undefined}>{stateLabel(t, presence(holder), holder) || t('state.online')}</Badge>}</td>
                <td>{owner === undefined ? null : <span className={css.line}><Avatar kind="human" name={owner.name} size={20} />{owner.name}</span>}</td>
                <td style={{ textAlign: 'right' }}><span className={css.rowAct}>{holder === undefined && <AssignMenu t={t} options={people.filter(item => item.status !== 'retired' && item.roleId === undefined && item.title === undefined).map(item => ({ id: item.id, person: item, text: item.name }))} onPick={(id) => { onAssign(role.id, id) }} />}</span></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && <div className={`${css.caption} ${css.emptyRow}`}>{t('roles.none')}</div>}
    </div>
  )
}

function Roster({ t, people, teams, roles, filters, onOpen }: ListProps): ReactNode {
  const query = filters.q.trim().toLowerCase()
  const list = people.filter(item => item.status !== 'retired' && (filters.kind === 'all' || item.kind === filters.kind) && matches(query, item.name))
    .filter((item) => { const role = roles.find(row => row.id === item.roleId); return filters.team === 'all' || role?.team === filters.team || (item.title !== undefined && teams.some(team => team.owner === item.id && team.id === filters.team)) })
  const retired = people.filter(item => item.status === 'retired')
  const groups: [string, PersonEntity[]][] = [
    [t('owners'), list.filter(item => item.title !== undefined)],
    [t('people'), list.filter(item => item.title === undefined && item.kind === 'human')],
    [t('agents'), list.filter(item => item.kind === 'agent')],
  ]
  return (
    <div className={css.roster}>
      {groups.filter(([, rows]) => rows.length > 0).map(([label, rows]) => (
        <section key={label}>
          <div className={`${css.caption} ${css.rosterHead}`}>{label}<span className={css.tnum}>{rows.length}</span></div>
          <div className={css.list}>
            {rows.map((item) => {
              const role = roles.find(row => row.id === item.roleId)
              const team = teams.find(row => row.id === role?.team)
              return (
                <button key={item.id} type="button" className={css.lrow} onClick={() => { onOpen(item.id) }}>
                  <Avatar kind={item.kind} name={item.name} size={28} state={presence(item)} />
                  <span className={`${css.name} ${css.trunc}`} style={{ width: 150 }}>{item.name}</span>
                  <span className={`${css.sub} ${css.grow} ${css.trunc}`}>{item.title ?? (role === undefined ? <span className={css.dim}>{item.status === 'invited' ? t('invited.roster') : t('role.none')}</span> : `${role.name} · ${team?.name ?? ''}`)}</span>
                  {item.kind === 'agent' && item.model !== undefined && <Badge v="outline">{item.model}</Badge>}
                  <span className={`${css.caption} ${css.stCol}`}>{stateLabel(t, presence(item), item)}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}
      {retired.length > 0 && <section>
        <div className={`${css.caption} ${css.rosterHead}`}>{t('retired')}<span className={css.tnum}>{retired.length}</span></div>
        <div className={css.list}>{retired.map(item => <button key={item.id} type="button" className={css.lrow} style={{ opacity: 0.8 }} onClick={() => { onOpen(item.id) }}><Avatar kind={item.kind} name={item.name} size={28} /><span className={`${css.name} ${css.trunc}`} style={{ width: 150 }}>{item.name}</span><span className={`${css.dim} ${css.grow}`}>{t('retired.note')}</span></button>)}</div>
      </section>}
      {list.length === 0 && <div className={`${css.sub} ${css.emptyRow}`}>{t('members.none')}</div>}
    </div>
  )
}

/**
 * Org & agents page.
 * @param props - copy, the model hook, and the commands.
 * @returns the page.
 */
export function Org({ t, useModel, commands, openPeek }: OrgProps): ReactNode {
  const model = useModel(state => state)
  const [view, setView] = useState<View>('chart')
  const [filters, setFilters] = useState<Filters>({ team: 'all', kind: 'all', q: '' })
  const [creating, setCreating] = useState<'agent' | 'role' | 'team' | 'invite' | null>(null)
  const [notice, setNotice] = useState<{ readonly text: string; readonly undo?: (() => Promise<Outcome>) | undefined } | null>(null)
  const { people, teams, roles } = model
  const filtered = filters.team !== 'all' || filters.kind !== 'all' || filters.q !== ''
  const active = useMemo(() => people.filter(item => item.status !== 'retired'), [people])
  const counts = { agents: active.filter(item => item.kind === 'agent').length, people: active.filter(item => item.kind === 'human').length, vacant: roles.filter(role => role.holder === undefined).length, free: active.filter(item => item.roleId === undefined && item.title === undefined).length }
  const empty = model.status === 'ready' && teams.length === 0 && active.length === 0
  const report = (outcome: Outcome, done: string): (void) => {
    if (outcome.ok) setNotice({ text: done, undo: outcome.undo })
    else setNotice({ text: t(outcome.key) })
  }
  const assign = (role: string, holder: string): (void) => { void commands.assign(role, holder).then((outcome) => { report(outcome, t('assigned')) }) }
  const clear = (): (void) => { setFilters({ team: 'all', kind: 'all', q: '' }) }
  const teamLabel = filters.team === 'all' ? t('teams.all') : teams.find(team => team.id === filters.team)?.name ?? t('team')
  const kindLabel = filters.kind === 'all' ? t('kind.all') : filters.kind === 'human' ? t('people') : t('agents')
  const lists: ListProps = { t, people, teams, roles, filters, escalations: escalationsOf(active, teams, roles), onAssign: assign, onOpen: openPeek }
  const items = [
    { id: 'chart' as const, label: t('view.chart'), icon: IconNetworkOutlineRegular },
    { id: 'graph' as const, label: t('view.graph'), icon: IconBranchOutlineRegular },
    { id: 'roles' as const, label: t('view.roles'), icon: IconListPenOutlineRegular },
    { id: 'roster' as const, label: t('view.roster'), icon: IconUsersOutlineRegular },
    { id: 'activity' as const, label: t('view.activity'), icon: IconClockOutlineRegular },
  ]
  const none = filtered && view === 'chart' && !roles.some(role => matches(filters.q.trim().toLowerCase(), role.name)) && free(active, filters).length === 0
  let body: ReactNode
  if (model.status === 'error') body = <ErrorState title={t('error.title')} desc={t('error.desc')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <OrgSkeleton label={t('loading')} />
  else if (empty) body = <EmptyState icon={IconNetworkOutlineRegular} title={t('empty.title')} desc={t('empty.desc')} />
  else if (view === 'activity') body = <Activity t={t} commands={commands} people={people} />
  else if (none) body = <EmptyState icon={IconSearchOutlineRegular} title={t('nomatch.title')} desc={t('nomatch.desc')} action={<Button onClick={clear}>{t('clear.filters')}</Button>} />
  else if (view === 'graph') body = <GraphView t={t} workspace={t('title')} people={active} roles={roles} teams={teams} selected={undefined} onOpen={openPeek} dim={() => false} />
  else body = view === 'chart' ? <Chart {...lists} /> : view === 'roles' ? <Roles {...lists} /> : <Roster {...lists} />
  return (
    <PageFrame width="work" style={{ boxSizing: 'border-box', height: '100%' }}>
      <div className={css.page}>
        <PageHeader title={t('title')} desc={empty ? t('subtitle.empty') : t('subtitle', { teams: teams.length, agents: counts.agents, people: counts.people, vacant: counts.vacant, free: counts.free })} />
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
          <Dropdown align="end" width={208} label={t('new')} trigger={p => <Button v="primary" icon={IconPlusOutlineRegular} ref={p.ref} onClick={p.onClick} aria-haspopup={p['aria-haspopup']} aria-expanded={p['aria-expanded']}>{t('new')}<I icon={IconChevronDownOutlineRegular} size={12} /></Button>}>
            {close => (['agent', 'role', 'team', 'invite'] as const).map(entry => <button key={entry} type="button" className={css.menuItem} role="menuitem" onClick={() => { setCreating(entry); close() }}>{t(`new.${entry}`)}</button>)}
          </Dropdown>
        </div>
        <div className={css.body} data-view={view}>{body}</div>
      </div>
      {creating === 'agent' && <NewAgentDialog t={t} roles={roles.filter(role => role.holder === undefined)} model={people.find(item => item.model !== undefined)?.model ?? ''} commands={commands} onClose={() => { setCreating(null) }}
        onDone={(outcome, name) => { report(outcome, t('created.done', { name })) }} />}
      {(creating === 'role' || creating === 'team') && <QuickDialog t={t} kind={creating} teams={teams} roles={roles} people={active} {...filters.team === 'all' ? {} : { defaultTeam: filters.team }} commands={commands} onClose={() => { setCreating(null) }}
        onDone={(outcome, name) => { report(outcome, t(`${creating}.created`, { name })) }} />}
      {creating === 'invite' && <InviteDialog t={t} known={new Set(people.flatMap(item => item.email === undefined ? [] : [item.email.toLowerCase()]))} commands={commands} onClose={() => { setCreating(null) }}
        onDone={(outcome) => { report(outcome, t('invite.created')) }} />}
      {notice !== null && <Toast text={notice.text} tone="success" {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }} onDone={() => { setNotice(null) }} />}
    </PageFrame>
  )
}

function free(active: readonly PersonEntity[], filters: Filters): PersonEntity[] {
  return active.filter(item => item.roleId === undefined && item.title === undefined && (filters.kind === 'all' || item.kind === filters.kind) && matches(filters.q.trim().toLowerCase(), item.name))
}
