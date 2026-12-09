/**
 * Streamlined Agent Profile (`/resident/:id`):
 * - No pretentious "Charter / Purpose / Skills / MCP" bloat.
 * - Capability surface is strictly: Model + System Prompt + Unified Plugin Permissions ("Everything is a Plugin").
 * - Roles are decoupled: view assigned roles (if any), assign to a new role, or unbind to make the agent standalone.
 * - Clear conversation distinction: "私聊" opens 1:1 DM in `#/chat/dm-<id>`, "发起工作会话" opens native DSH Work Session.
 */
import { useEffect, useState } from 'react'
import { Avatar, Button, Card, EmptyState, Field, IconChevronRight, IconMemory, IconMore, IconPause, IconPlay, ListRow, Menu, Notice, Select, Skeleton, StatusChip, Tabs, toast } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { openDirectMessage } from '../../screens/channels/dmHelper.ts'
import { actions, store, useStore, type Id, type Resident } from '../../store/index.ts'
import { getOrg, residentCapabilitiesOf } from '../../store/domains/org.ts'
import { AgentCapabilitySummary, AgentConfigEditor, unifiedPluginIdsOf, type AgentConfigDraft } from '../client-ui-org/agentConfigEditor.tsx'
import { RES_CHIP, reportError, useOrgData } from '../client-ui-org/model.ts'
import '../client-ui-org/i18n.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './resident.module.css'

type Tab = 'config' | 'roles'
const TABS: Tab[] = ['config', 'roles']

function ConfigTab({ r }: { r: Resident }) {
  const lang = useLang()
  const zh = lang === 'zh'
  const resolved = residentCapabilitiesOf(r)
  const mergedPlugins = unifiedPluginIdsOf(resolved.plugins, resolved.mcpServers)

  const [draft, setDraft] = useState<AgentConfigDraft>(() => ({
    model: resolved.model,
    systemPrompt: loc(resolved.systemPrompt, lang),
    plugins: mergedPlugins,
    skills: [],
    mcpServers: [],
  }))
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const cur = residentCapabilitiesOf(r)
    setDraft({
      model: cur.model,
      systemPrompt: loc(cur.systemPrompt, lang),
      plugins: unifiedPluginIdsOf(cur.plugins, cur.mcpServers),
      skills: [],
      mcpServers: [],
    })
  }, [r.id, r.revision, lang])

  const dirty =
    draft.model !== resolved.model ||
    draft.systemPrompt !== loc(resolved.systemPrompt, lang) ||
    draft.plugins.join(',') !== mergedPlugins.join(',')

  const generatePrompt = (): string => {
    const name = loc(r.name, lang)
    return zh
      ? `你是智能体「${name}」。\n\n工作原则：\n- 直接给出清晰、可验证的结果，附带关键文件或数据来源。\n- 对标注为「每次询问」的插件操作，在执行前先向成员确认。`
      : `You are ${name}.\n\nWorking rules:\n- Deliver clear, verified outputs with concrete references.\n- Ask before running plugin actions marked Ask First.`
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      await actions.residentProfile.updateCapabilities(r.id, {
        model: draft.model,
        systemPrompt: draft.systemPrompt.trim() === loc(resolved.systemPrompt, lang) ? resolved.systemPrompt : draft.systemPrompt.trim(),
        plugins: draft.plugins,
        skills: [],
        mcpServers: [],
      })
      toast({ title: zh ? '已保存系统提示词与插件权限' : 'Saved prompt & plugin permissions', tone: 'success' })
    } catch (e) {
      reportError(e, () => { void save() })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.tab}>
      <AgentConfigEditor value={draft} onChange={setDraft} onGeneratePrompt={generatePrompt} />
      <div className={css.btnRow}>
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => { void save() }}>
          {zh ? '保存配置' : 'Save configuration'}
        </Button>
      </div>
    </div>
  )
}

function RolesAndSessionsTab({ r }: { r: Resident }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const data = useOrgData()
  const org = useStore((s) => s.org ?? getOrg())
  const sessions = useStore((s) => s.c.sessions)
  const threads = org.threads[r.id] ?? []
  const heldRoles = data.roleViews.filter((rv) => rv.holders.some((h) => h.kind === 'agent' && h.id === r.id))
  const availableRoles = data.roleViews.filter((rv) => !rv.holders.some((h) => h.kind === 'agent' && h.id === r.id))
  const [pickRoleId, setPickRoleId] = useState('')

  const assignRole = async () => {
    if (!pickRoleId) return
    try {
      await actions.orgChart.assign(pickRoleId, r.id, 'agent')
      setPickRoleId('')
      toast({ title: zh ? '已分配岗位' : 'Role assigned', tone: 'success' })
    } catch (e) {
      reportError(e)
    }
  }

  const unbindRole = async (assignmentId: string) => {
    try {
      await actions.orgChart.endAssignment(assignmentId)
      toast({ title: zh ? '已解除岗位绑定（智能体继续保留）' : 'Unbound from role (agent kept)', tone: 'success' })
    } catch (e) {
      reportError(e)
    }
  }

  return (
    <div className={css.tab} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <section>
        <h3 className={css.h3}>{zh ? '当前分配岗位（可选，不强绑）' : 'Assigned roles (optional, decoupled)'}</h3>
        <p className={css.muted}>
          {zh
            ? '智能体与岗位相互独立：可同时兼任多个岗位，也可解除所有岗位作为独立智能体使用。'
            : 'Agents and roles are decoupled: an agent can hold zero, one, or multiple roles.'}
        </p>
        {heldRoles.length === 0 ? (
          <Notice tone="info">{zh ? '当前未绑定任何岗位（独立智能体）。' : 'Currently not bound to any role (standalone agent).'}</Notice>
        ) : (
          <div className={css.rows}>
            {heldRoles.map((rv) => {
              const holder = rv.holders.find((h) => h.kind === 'agent' && h.id === r.id)
              return (
                <ListRow
                  key={rv.role.id}
                  onClick={() => { navigate(`/org/role/${rv.role.id}`) }}
                  title={loc(rv.role.name, lang)}
                  subtitle={data.circleName(rv.role.circleId)}
                  trailing={holder ? (
                    <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); void unbindRole(holder.assignment.id) }}>
                      {zh ? '解除绑定' : 'Unbind'}
                    </Button>
                  ) : <IconChevronRight size={14} />}
                />
              )
            })}
          </div>
        )}
        {availableRoles.length > 0 && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'end', flexWrap: 'wrap' }}>
            <div style={{ minWidth: 240, flex: 1 }}>
              <Field label={zh ? '分配到已有岗位' : 'Assign to an existing role'}>
                <Select
                  value={pickRoleId}
                  onChange={setPickRoleId}
                  options={[
                    { value: '', label: zh ? '选择岗位…' : 'Choose a role…' },
                    ...availableRoles.map((rv) => ({
                      value: rv.role.id,
                      label: `${data.circleName(rv.role.circleId)} · ${loc(rv.role.name, lang)}${rv.vacant ? (zh ? '（空缺）' : ' (Vacant)') : ''}`,
                    })),
                  ]}
                />
              </Field>
            </div>
            <Button disabled={!pickRoleId} onClick={() => { void assignRole() }}>{zh ? '分配岗位' : 'Assign'}</Button>
          </div>
        )}
      </section>

      <section>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 className={css.h3} style={{ margin: 0 }}>{zh ? '关联原生工作会话 (Work Sessions)' : 'Work Sessions'}</h3>
          <Button size="sm" variant="secondary" onClick={() => { navigate(`/session/new?creator=agent&resident=${r.id}`) }}>
            {zh ? '+ 新建工作会话' : '+ New work session'}
          </Button>
        </div>
        {threads.length === 0 ? (
          <p className={css.muted}>{zh ? '暂无工作会话记录。日常沟通请点击右上角「去私聊」，需要执行代码或工具任务时发起「工作会话」。' : 'No work sessions yet. Use Message for 1:1 chat, or Start work session for workspace tasks.'}</p>
        ) : (
          <div className={css.rows}>
            {threads.map((th) => {
              const sid = th.sessionIndex !== undefined ? sessions[th.sessionIndex]?.id : undefined
              return (
                <div key={th.id} className={css.rowLine} data-clickable={sid ? true : undefined} role={sid ? 'button' : undefined} tabIndex={sid ? 0 : undefined} onClick={() => { if (sid) navigate(ROUTES.session(sid)) }} onKeyDown={(e) => { if (sid && e.key === 'Enter') navigate(ROUTES.session(sid)) }}>
                  <span className={css.rowMain}>{loc(th.title, lang)}</span>
                  <span className={css.muted}>{relativeTime(th.at, lang)}</span>
                  <span className={css.num}>{f.money(th.cost)}</span>
                  <StatusChip status={th.status === 'idle' ? 'done' : th.status === 'running' ? 'running' : 'needs-you'} label={t(`resident.thread.${th.status}`)} />
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}

function ProfileSkeleton({ label }: { label: string }) {
  return <div aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}><Skeleton height={110} /><Skeleton height={280} /></div>
}

export function ResidentProfile({ id, tab }: { id: Id; tab: string | null }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const data = useOrgData()
  const r = data.residents.find((x) => x.id === id)
  const [current, setCurrent] = useState<Tab>(() => (tab === 'roles' || tab === 'threads' ? 'roles' : 'config'))
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState(false)

  const heldRoles = r ? data.roleViews.filter((rv) => rv.holders.some((h) => h.kind === 'agent' && h.id === r.id)) : []
  const roleSubtitle = heldRoles.length > 0
    ? heldRoles.map((rv) => `${data.circleName(rv.role.circleId)} · ${loc(rv.role.name, lang)}`).join(' / ')
    : (zh ? '独立智能体（未绑定岗位）' : 'Standalone agent (no role bound)')

  const togglePause = async (): Promise<void> => {
    if (!r) return
    setBusy(true)
    try { await actions.residentProfile.setPaused(r.id, !r.paused); toast({ title: r.paused ? t('resident.resumed') : t('resident.paused'), tone: 'success' }) } catch (e) { reportError(e) } finally { setBusy(false) }
  }

  const name = r ? loc(r.name, lang) : t('resident.title')
  const caps = r ? residentCapabilitiesOf(r) : undefined

  return (
    <Page title={name} subtitle={r ? roleSubtitle : undefined}
      breadcrumb={[{ label: zh ? '组织与智能体' : 'Organization', onClick: () => { navigate(ROUTES.org) } }, { label: name }]}
      actions={r && r.state !== 'archived' ? <>
        <Button icon={<IconMemory size={14} />} onClick={() => { navigate(`/memory?scope=agent&agent=${r.id}`) }}>{zh ? '记忆' : 'Memory'}</Button>
        <Button icon={r.paused ? <IconPlay size={14} /> : <IconPause size={14} />} loading={busy} onClick={() => { void togglePause() }}>{r.paused ? t('resident.resume') : t('resident.pause')}</Button>
        <Button variant="secondary" onClick={() => { navigate(`/session/new?creator=agent&resident=${r.id}`) }}>{zh ? '发起工作会话' : 'Start work session'}</Button>
        <Button variant="accent" onClick={() => { openDirectMessage(r.id) }}>{zh ? '去私聊' : 'Message'}</Button>
        <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end" anchor={<Button iconOnly aria-label={t('common.more')} icon={<IconMore size={16} />} onClick={() => { setMenu(!menu) }} />}
          onSelect={(mid) => {
            setMenu(false)
            if (mid === 'archive') {
              store.update('residents', r.id, { state: 'archived', paused: true }, 'resident', { en: 'Archived agent', zh: '归档了智能体' })
              toast({ title: zh ? '已归档智能体' : 'Agent archived', tone: 'info' })
            }
          }}
          items={[{ id: 'archive', label: zh ? '归档智能体' : 'Archive agent', danger: true }]} />
      </> : undefined}>
      <StateGate skeleton={<ProfileSkeleton label={t('common.loading')} />} isEmpty={!r}
        empty={<EmptyState illustration="agents" title={t('resident.gone')} body={t('resident.goneBody')} primary={<Button onClick={() => { navigate(ROUTES.org) }}>{zh ? '返回组织与智能体' : 'Back to Organization'}</Button>} />}
        onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {r && caps && (
          <>
            <Card padded={false} className={css.hero}>
              <div className={css.heroBand} aria-hidden="true" />
              <div className={css.heroBody}>
                <span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={name} size={56} status={r.paused ? 'away' : 'online'} /></span>
                <div className={css.heroText}>
                  <div className={css.chips}>
                    <StatusChip status={r.paused ? 'paused' : RES_CHIP[r.state]} label={r.paused ? t('org.paused') : t(`org.state.${r.state}`)} />
                    <span className={css.modelChip}>{caps.model}</span>
                  </div>
                  <AgentCapabilitySummary mcpServers={caps.mcpServers} plugins={caps.plugins} showNames />
                </div>
              </div>
            </Card>

            {r.state === 'archived' && (
              <Notice tone="info" title={t('resident.archived')} action={<Button size="sm" onClick={() => {
                store.update('residents', r.id, { state: 'active', paused: false }, 'resident', { en: 'Restored agent', zh: '恢复了智能体' })
                toast({ title: zh ? '已恢复' : 'Restored', tone: 'success' })
              }}>{zh ? '恢复启用' : 'Restore'}</Button>}>{t('resident.archivedBody')}</Notice>
            )}

            <Card padded={false} className={css.panel}>
              <div className={css.tabsBar}>
                <Tabs
                  value={current}
                  onChange={(v) => { setCurrent(v) }}
                  label={name}
                  items={TABS.map((x) => ({
                    value: x,
                    label: x === 'config' ? (zh ? '系统提示词与插件权限' : 'Prompt & plugin permissions') : (zh ? '分配岗位与工作会话' : 'Roles & work sessions'),
                    ...(x === 'roles' ? { count: heldRoles.length } : { count: unifiedPluginIdsOf(caps.plugins, caps.mcpServers).length }),
                  }))}
                />
              </div>
              <div role="tabpanel" className={css.panelBody}>
                {current === 'config' ? <ConfigTab r={r} /> : <RolesAndSessionsTab r={r} />}
              </div>
            </Card>
          </>
        )}
      </StateGate>
    </Page>
  )
}
