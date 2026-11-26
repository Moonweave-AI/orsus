/**
 * Unified Members & Agents roster + In-Place Member Peek + In-Place Invite Member Sheet:
 * - Zero route jumps: clicking any member, agent, role, or "Invite member" stays right on `#/org`.
 * - Controlled toolbar mode lets `OrgChart.tsx` share the exact same top `FilterBar` geometry across both tabs.
 */
import { useMemo, useState } from 'react'
import { Avatar, Button, Card, DataTable, EmptyState, Field, IconChevronRight, ListRow, Select, Sheet, StatusChip, TextInput, cx, toast, type Column } from '../../ds/index.ts'
import { ProgressBar } from '../../ds/charts/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { openDirectMessage } from '../../screens/channels/dmHelper.ts'
import { actions, store, type MemberRole } from '../../store/index.ts'
import { RES_CHIP, circleColors, reportError, useOrgData } from './model.ts'
import { residentCapabilitiesOf } from '../../store/domains/org.ts'
import { AgentCapabilitySummary } from './agentConfigEditor.tsx'
import './i18n.ts'
import './i18nV4.ts'
import css from './org.module.css'

export type RosterKindFilter = 'all' | 'agent' | 'human' | 'unassigned'

interface Entry {
  id: string
  kind: 'human' | 'agent'
  name: string
  title: string
  circles: string[]
  circleIds: string[]
  unassigned: boolean
  rank: number
  lastAt: number
  cost?: number
  budget?: number
  model?: string
  resState?: keyof typeof RES_CHIP
  spaceRole?: string
  online: boolean
  mcpServers?: string[]
  plugins?: string[]
}

/** In-place Invite Member Sheet (never jumps away to `/space/members`). */
export function InviteMemberSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const lang = useLang()
  const zh = lang === 'zh'
  const data = useOrgData()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [spaceRole, setSpaceRole] = useState<MemberRole>('member')
  const [orgRoleId, setOrgRoleId] = useState('')
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || !email.includes('@') || busy) return
    setBusy(true)
    try {
      const now = Date.now()
      const spaceId = store.state.currentSpaceId ?? 'sp-moonloom'
      const member = store.insert('members', {
        id: store.nextId('m'),
        createdAt: now,
        updatedAt: now,
        revision: 1,
        spaceId,
        name: { en: name.trim(), zh: name.trim() },
        email: email.trim(),
        title: { en: '', zh: '' },
        role: spaceRole,
        hue: (name.charCodeAt(0) * 37) % 360,
        lastSeenAt: now,
        invitedAt: now,
      }, 'member', { en: `Invited ${name.trim()}`, zh: `邀请了成员 ${name.trim()}` })

      if (orgRoleId) {
        await actions.orgChart.assign(orgRoleId, member.id, 'human')
      }
      toast({ title: zh ? `已邀请成员「${name.trim()}」` : `Invited ${name.trim()}`, tone: 'success' })
      setName('')
      setEmail('')
      setOrgRoleId('')
      setTouched(false)
      onClose()
    } catch (e) {
      reportError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={zh ? '邀请成员' : 'Invite member'}
      subtitle={zh ? '邀请新成员加入空间协作；无需绑定岗位，也可按需指定岗位。' : 'Invite a teammate to this Space; binding to a role is optional.'}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
          <Button variant="accent" loading={busy} onClick={() => { void submit() }}>{zh ? '发送邀请' : 'Invite'}</Button>
        </>
      }
    >
      <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label={zh ? '成员姓名' : 'Name'} required error={touched && !name.trim() ? (zh ? '请输入成员姓名' : 'Enter name') : undefined}>
          <TextInput autoFocus value={name} placeholder={zh ? '例如：陈思远' : 'e.g. Alex Chen'} onChange={(e) => { setName(e.target.value) }} />
        </Field>
        <Field label={zh ? '邮箱地址' : 'Email'} required error={touched && !email.includes('@') ? (zh ? '请输入有效邮箱' : 'Enter a valid email') : undefined}>
          <TextInput type="email" value={email} placeholder="teammate@company.com" onChange={(e) => { setEmail(e.target.value) }} />
        </Field>
        <Field label={zh ? '空间权限角色' : 'Space permission'}>
          <Select
            value={spaceRole}
            onChange={(v) => { setSpaceRole(v as MemberRole) }}
            options={[
              { value: 'member', label: zh ? '成员（可协作与编辑）' : 'Member' },
              { value: 'admin', label: zh ? '管理员（可管理组织与设置）' : 'Admin' },
              { value: 'guest', label: zh ? '访客（受限访问）' : 'Guest' },
            ]}
          />
        </Field>
        <Field label={zh ? '分配组织岗位（可选）' : 'Assign role (optional)'}>
          <Select
            value={orgRoleId}
            onChange={setOrgRoleId}
            options={[
              { value: '', label: zh ? '暂不绑定岗位（独立成员）' : 'Unassigned (independent)' },
              ...data.roleViews.map((rv) => ({
                value: rv.role.id,
                label: `${data.circleName(rv.role.circleId)} · ${loc(rv.role.name, lang)}${rv.vacant ? (zh ? '（待分配）' : ' (Vacant)') : ''}`,
              })),
            ]}
          />
        </Field>
        <button type="submit" hidden />
      </form>
    </Sheet>
  )
}

/** In-place Member Detail & Role Assignment Sheet (zero route jumps). */
export function MemberDetailBody({
  id,
  onClose,
  onOpenRole,
}: {
  id: string | undefined
  onClose: () => void
  onOpenRole: (roleId: string) => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const data = useOrgData()
  const [pickRole, setPickRole] = useState('')
  const m = data.members.find((x) => x.id === id)
  const roles = data.roleViews.filter((r) => r.holders.some((h) => h.id === id))
  const availRoles = data.roleViews.filter((r) => !r.holders.some((h) => h.id === id))

  const assign = async (): Promise<void> => {
    if (!m || !pickRole) return
    try {
      await actions.orgChart.assign(pickRole, m.id, 'human')
      setPickRole('')
      toast({ title: zh ? '已分配岗位' : 'Role assigned', tone: 'success' })
    } catch (e) { reportError(e) }
  }

  if (!m) return null
  return (
    <div className={css.detail}>
      <div className={css.peekHero}>
        <Avatar kind="human" name={loc(m.name, lang)} size={72} status={Date.now() - m.lastSeenAt < 3600_000 ? 'online' : 'offline'} />
        <div className={css.holderCardText}>
          <strong className={css.peekName}>{loc(m.name, lang)}</strong>
          <span className={css.muted}>{loc(m.title, lang) || (zh ? '独立成员（未绑定岗位）' : 'Member (unassigned)')}</span>
          <span className={css.muted}>{m.email}</span>
        </div>
      </div>
      <div className={css.peekFacts}>
        <span className={css.pill}>{t('org.members.spaceRole', { role: t(`org.members.role.${m.role}`) })}</span>
        <span className={css.pill}>{t('org.members.seen', { when: relativeTime(m.lastSeenAt, lang) })}</span>
      </div>
      <section>
        <h3 className={css.h3}>{zh ? '当前分配岗位' : 'Assigned roles'}</h3>
        {roles.length === 0 ? (
          <p className={css.muted}>{zh ? '暂未绑定岗位（成员无需绑定岗位即可直接协作）。' : 'No role bound (members can collaborate standalone).'}</p>
        ) : (
          <Card padded={false} className={css.rowsCard}>
            {roles.map((r) => {
              const holder = r.holders.find((h) => h.id === m.id)
              return (
                <ListRow
                  key={r.role.id}
                  onClick={() => { onOpenRole(r.role.id) }}
                  title={loc(r.role.name, lang)}
                  subtitle={data.circleName(r.role.circleId)}
                  trailing={
                    holder ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation()
                          void actions.orgChart.endAssignment(holder.assignment.id).then(() => {
                            toast({ title: zh ? '已解除岗位绑定' : 'Unassigned role', tone: 'info' })
                          })
                        }}
                      >
                        {zh ? '解绑' : 'Unbind'}
                      </Button>
                    ) : <IconChevronRight size={14} />
                  }
                />
              )
            })}
          </Card>
        )}
        {availRoles.length > 0 && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <div style={{ flex: 1 }}>
              <Select
                value={pickRole}
                onChange={setPickRole}
                placeholder={zh ? '选择岗位进行分配…' : 'Assign a role…'}
                options={availRoles.map((rv) => ({
                  value: rv.role.id,
                  label: `${data.circleName(rv.role.circleId)} · ${loc(rv.role.name, lang)}${rv.vacant ? (zh ? '（待分配）' : ' (Vacant)') : ''}`,
                }))}
              />
            </div>
            <Button disabled={!pickRole} onClick={() => { void assign() }}>{zh ? '分配' : 'Assign'}</Button>
          </div>
        )}
      </section>
      <div className={css.btnRow}>
        <Button variant="accent" onClick={() => { onClose(); openDirectMessage(m.id) }}>{zh ? '发起私聊' : 'Message'}</Button>
      </div>
    </div>
  )
}

export function MemberPeek({
  id,
  onClose,
  onOpenRole,
}: {
  id: string | undefined
  onClose: () => void
  onOpenRole: (roleId: string) => void
}) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const m = data.members.find((x) => x.id === id)
  return (
    <Sheet open={id !== undefined} onClose={onClose} title={m ? loc(m.name, lang) : t('org.members.person')} subtitle={t('org.members.person')} width={460}>
      <MemberDetailBody id={id} onClose={onClose} onOpenRole={onOpenRole} />
    </Sheet>
  )
}

const CAT_FALLBACK = 'slate'

function PersonCard({ e, colors, onOpen }: { e: Entry; colors: Map<string, string>; onOpen: () => void }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const isAgent = e.kind === 'agent'
  const validCircles = e.circleIds.filter(Boolean)
  return (
    <Card interactive className={css.person} onClick={onOpen} role="button" tabIndex={0} aria-label={e.name}
      onKeyDown={(ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); onOpen() } }}>
      <div className={css.personTop}>
        <span className={css.avatarWrap} data-state={e.resState}><Avatar kind={e.kind} name={e.name} size={56} status={e.online ? 'online' : 'offline'} /></span>
        <span className={css.personTag}>
          {isAgent && e.resState ? <StatusChip status={RES_CHIP[e.resState]} label={t(`org.state.${e.resState}`)} /> : e.spaceRole ? <span className={css.pill}>{e.spaceRole}</span> : null}
        </span>
      </div>
      <div className={css.personName}>{e.name}{isAgent && <span className={css.tag}>{t('org.agent')}</span>}</div>
      <div className={css.personTitle}>{e.title || (isAgent ? (zh ? '独立智能体（未绑定岗位）' : 'Standalone agent') : (zh ? '未分配岗位' : 'Unassigned'))}</div>
      <div className={css.circleChips}>
        {validCircles.length === 0
          ? <span className={css.pill}>{zh ? '独立 / 未归属团队' : 'Independent'}</span>
          : [...new Set(validCircles)].slice(0, 3).map((id, i) => <span key={id} className={css.circleChip} style={{ '--nc': `var(--dsx-cat-${colors.get(id) ?? CAT_FALLBACK})` } as React.CSSProperties}>{e.circles[i] ?? ''}</span>)}
      </div>
      <div className={css.personFoot}>
        {isAgent ? (
          <>
            {e.plugins && <AgentCapabilitySummary mcpServers={e.mcpServers} plugins={e.plugins} />}
            <span className={css.footRow}><span className={css.muted}>{e.model}</span><span className={css.num}>{f.money(Math.round(e.cost ?? 0))}</span></span>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }} onClick={(ev) => { ev.stopPropagation() }}>
              <Button size="sm" variant="secondary" onClick={() => { openDirectMessage(e.id) }}>{zh ? '私聊' : 'Message'}</Button>
              <Button size="sm" variant="ghost" onClick={() => { navigate(`/session/new?creator=agent&resident=${e.id}`) }}>{zh ? '工作会话' : 'Work session'}</Button>
              <Button size="sm" variant="ghost" onClick={onOpen}>{zh ? '配置' : 'Config'}</Button>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className={css.presence} data-on={e.online || undefined}><span aria-hidden="true" />{e.online ? t('org.members.online') : t('org.members.seen', { when: relativeTime(e.lastAt, lang) })}</span>
            <span onClick={(ev) => { ev.stopPropagation() }}>
              <Button size="sm" variant="ghost" onClick={() => { openDirectMessage(e.id) }}>{zh ? '私聊' : 'Message'}</Button>
            </span>
          </div>
        )}
      </div>
    </Card>
  )
}

export function useRosterEntries() {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  return useMemo<Entry[]>(() => {
    const people = data.members.map((m): Entry => {
      const rv = data.roleViews.filter((r) => r.holders.some((h) => h.id === m.id))
      const online = Date.now() - m.lastSeenAt < 3600_000
      const ids = [...new Set(rv.map((r) => r.role.circleId))]
      const roleNames = rv.map((r) => loc(r.role.name, lang)).join(' · ')
      return {
        id: m.id,
        kind: 'human',
        name: loc(m.name, lang),
        title: roleNames || loc(m.title, lang),
        circles: ids.map((id) => data.circleName(id)),
        circleIds: ids,
        unassigned: rv.length === 0,
        rank: m.role === 'owner' ? 0 : 1,
        lastAt: m.lastSeenAt,
        online,
        spaceRole: t(`org.members.role.${m.role}`),
      }
    })
    const agents = data.residents
      .filter((r) => r.state !== 'archived')
      .map((r): Entry => {
        const heldRoles = data.roleViews.filter((rv) => rv.holders.some((h) => h.kind === 'agent' && h.id === r.id))
        const caps = residentCapabilitiesOf(r)
        const cIds = heldRoles.length > 0 ? [...new Set(heldRoles.map((rv) => rv.role.circleId))] : []
        return {
          id: r.id,
          kind: 'agent',
          name: loc(r.name, lang),
          title: heldRoles.map((rv) => loc(rv.role.name, lang)).join(' · '),
          circles: cIds.map((cid) => data.circleName(cid)),
          circleIds: cIds,
          unassigned: heldRoles.length === 0,
          rank: 2,
          lastAt: r.heartbeatAt,
          cost: r.stats.cost,
          budget: r.budget,
          model: caps.model,
          resState: r.state,
          online: Date.now() - r.heartbeatAt < 3600_000 && !r.paused,
          mcpServers: caps.mcpServers,
          plugins: caps.plugins,
        }
      })
    return [...people, ...agents]
  }, [data, lang, t])
}

export function MembersRosterView({
  kindFilter,
  search,
  layout,
  onResetFilters,
  onOpenAgent,
  onOpenMember,
}: {
  kindFilter: RosterKindFilter
  search: string
  layout: 'cards' | 'table'
  onResetFilters: () => void
  onOpenAgent: (id: string) => void
  onOpenMember: (id: string) => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const data = useOrgData()
  const colors = useMemo(() => circleColors(data.tree), [data.tree])
  const entries = useRosterEntries()

  const q = search.trim().toLowerCase()
  const filtered = entries
    .filter((e) => {
      if (kindFilter === 'agent' && e.kind !== 'agent') return false
      if (kindFilter === 'human' && e.kind !== 'human') return false
      if (kindFilter === 'unassigned' && !e.unassigned) return false
      if (q && !`${e.name} ${e.title} ${e.circles.join(' ')}`.toLowerCase().includes(q)) return false
      return true
    })
    .sort((a, b) => a.rank - b.rank || b.lastAt - a.lastAt)

  const open = (e: Entry): void => {
    if (e.kind === 'agent') onOpenAgent(e.id)
    else onOpenMember(e.id)
  }

  const cols: Column<Entry>[] = [
    { key: 'name', header: t('org.dir.col.name'), render: (e) => <span className={css.nameCell}><span className={css.avatarWrap} data-state={e.resState}><Avatar kind={e.kind} name={e.name} size={32} status={e.online ? 'online' : 'offline'} /></span><span className={css.cellStack}><span className={css.cellTitle}>{e.name}{e.kind === 'agent' && <span className={css.tag}>{t('org.agent')}</span>}</span><span className={css.cellSub}>{e.title || (zh ? '未绑定岗位' : 'Unassigned')}</span></span></span> },
    { key: 'circles', header: zh ? '所属团队' : 'Team', hideBelow: 760, render: (e) => e.circleIds.filter(Boolean).length === 0 ? <span className={css.muted}>{zh ? '独立' : 'Standalone'}</span> : <span className={css.circleChips}>{[...new Set(e.circleIds.filter(Boolean))].slice(0, 2).map((id, i) => <span key={id} className={css.circleChip} style={{ '--nc': `var(--dsx-cat-${colors.get(id) ?? CAT_FALLBACK})` } as React.CSSProperties}>{e.circles[i] ?? ''}</span>)}</span> },
    { key: 'status', header: t('org.dir.col.status'), render: (e) => e.kind === 'agent' && e.resState ? <StatusChip status={RES_CHIP[e.resState]} label={t(`org.state.${e.resState}`)} /> : <span className={css.presence} data-on={e.online || undefined}><span aria-hidden="true" />{e.online ? t('org.members.online') : t('org.members.active')}</span> },
    { key: 'spend', header: t('org.dir.col.spend'), numeric: true, hideBelow: 900, render: (e) => e.kind === 'agent' ? <span className={css.costCell}><span className={css.num}>{f.money(Math.round(e.cost ?? 0))}</span><ProgressBar value={e.budget ? ((e.cost ?? 0) / e.budget) * 100 : 0} color="violet" size="sm" ariaLabel={t('org.col.cost')} /></span> : <span className={css.muted}>—</span> },
    { key: 'act', header: '', width: 80, align: 'end', render: (e) => <Button size="sm" variant="ghost" onClick={(ev) => { ev.stopPropagation(); openDirectMessage(e.id) }}>{zh ? '私聊' : 'Message'}</Button> },
  ]

  if (filtered.length === 0) {
    return (
      <Card>
        <EmptyState compact illustration="search-none" title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={<Button onClick={onResetFilters}>{t('org.clearFilters')}</Button>} />
      </Card>
    )
  }

  return layout === 'cards' ? (
    <div className={cx(css.people, css.directory)}>{filtered.map((e) => <PersonCard key={e.id} e={e} colors={colors} onOpen={() => { open(e) }} />)}</div>
  ) : (
    <Card padded={false} className={css.tableCard}><DataTable columns={cols} rows={filtered} onRowClick={open} caption={t('org.members.title')} /></Card>
  )
}
