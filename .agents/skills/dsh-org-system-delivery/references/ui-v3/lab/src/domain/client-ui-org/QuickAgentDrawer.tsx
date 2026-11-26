/**
 * Decoupled "+ New Agent" drawer:
 * - Agents do NOT need to bind to a Role or Team/Circle; they can be created standalone and assigned to roles later.
 * - Capabilities follow "Everything is a Plugin": strictly Model + System Prompt + Plugin Permissions.
 */
import { useEffect, useState } from 'react'
import { Button, Field, Select, Sheet, TextInput, toast } from '../../ds/index.ts'
import { loc, useLang } from '../../i18n/index.ts'
import { openDirectMessage } from '../../screens/channels/dmHelper.ts'
import { store } from '../../store/index.ts'
import { AgentConfigEditor, type AgentConfigDraft } from './agentConfigEditor.tsx'
import { useOrgData } from './model.ts'

export function QuickAgentDrawer({
  open,
  onClose,
  defaultRoleId,
}: {
  open: boolean
  onClose: () => void
  defaultRoleId?: string | undefined
  defaultCircleId?: string | undefined
  onOpenTemplates?: (() => void) | undefined
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const data = useOrgData()
  const [name, setName] = useState('')
  const [roleId, setRoleId] = useState(defaultRoleId ?? '')
  useEffect(() => {
    if (open) setRoleId(defaultRoleId ?? '')
  }, [open, defaultRoleId])
  const [config, setConfig] = useState<AgentConfigDraft>({
    model: 'Claude-Sonnet-4.5',
    systemPrompt: '',
    plugins: ['dsh-fs', 'dsh-web'],
    pluginPermissions: { 'dsh-fs': 'write', 'dsh-web': 'read' },
    skills: [],
    mcpServers: [],
  })

  const generatePrompt = (): string => {
    const n = name.trim() || (zh ? '智能体助手' : 'Assistant')
    const pickedRole = data.roleViews.find((r) => r.role.id === roleId)
    const roleHint = pickedRole ? (zh ? `，当前协助「${loc(pickedRole.role.name, lang)}」岗位` : `, assisting on ${loc(pickedRole.role.name, lang)}`) : ''
    return zh
      ? `你是「${n}」${roleHint}。\n\n工作准则：\n- 直接、清晰地交付可验证的结果，附带关键依据。\n- 对标注为「每次询问」的插件操作，执行前先确认。`
      : `You are ${n}${roleHint}.\n\nWorking rules:\n- Deliver clear, verified results with concrete references.\n- Ask before running actions marked Ask First.`
  }

  const create = (mode: 'dm' | 'profile') => {
    const trimmedName = name.trim()
    if (!trimmedName) return
    const promptText = config.systemPrompt.trim() || generatePrompt()
    const spaceId = store.state.currentSpaceId ?? 'sp-moonloom'
    const pickedRole = roleId ? data.roleViews.find((r) => r.role.id === roleId)?.role : undefined
    const t = Date.now()

    const resident = store.insert('residents', {
      id: store.nextId('a'),
      createdAt: t,
      updatedAt: t,
      revision: 1,
      spaceId,
      name: { en: trimmedName, zh: trimmedName },
      model: config.model,
      roleId: pickedRole?.id ?? '',
      circleId: pickedRole?.circleId ?? '',
      state: 'active',
      hue: 250,
      charter: { text: { en: promptText, zh: promptText }, version: 1, status: 'approved' },
      systemPrompt: { en: promptText, zh: promptText },
      plugins: [...config.plugins],
      skills: [],
      mcpServers: [],
      duties: [],
      autonomy: [
        { capability: 'space.read', level: 'auto' },
        { capability: 'space.write', level: 'ask' },
      ],
      facts: [],
      stats: { tasksDone: 0, cost: 0, uptime: 100, accept: 100 },
      heartbeatAt: t,
      budget: 100,
      paused: false,
    }, 'resident', { en: `Created agent ${trimmedName}`, zh: `创建智能体 ${trimmedName}` })

    if (pickedRole) {
      store.insert('assignments', {
        id: store.nextId('as'),
        createdAt: t,
        updatedAt: t,
        revision: 1,
        roleId: pickedRole.id,
        holderId: resident.id,
        holderKind: 'agent',
        since: t,
        autonomy: 'ask',
      }, 'assignment', { en: `Assigned ${trimmedName}`, zh: `分配岗位给 ${trimmedName}` })
    }

    toast({ title: zh ? `智能体「${trimmedName}」已创建` : `Created ${trimmedName}`, tone: 'success' })
    setName('')
    setRoleId('')
    onClose()
    if (mode === 'dm') openDirectMessage(resident.id)
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={zh ? '新建智能体' : 'New agent'}
      subtitle={zh ? '无需绑定岗位即可独立创建；仅需配置系统提示词与插件权限。' : 'Create standalone without binding to a role; configure only System Prompt & Plugin Permissions.'}
      width={600}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label={zh ? '智能体名称' : 'Agent name'} required>
            <TextInput autoFocus value={name} placeholder={zh ? '例如：代码审查员 / 数据助手' : 'e.g. Code Reviewer'} onChange={(e) => { setName(e.target.value) }} />
          </Field>
          <Field label={zh ? '分配岗位（可选，不绑也可直接用）' : 'Assign role (optional)'}>
            <Select
              value={roleId}
              onChange={setRoleId}
              options={[
                { value: '', label: zh ? '暂不绑定岗位（独立智能体）' : 'Unassigned (standalone agent)' },
                ...data.roleViews.map((rv) => ({
                  value: rv.role.id,
                  label: `${data.circleName(rv.role.circleId)} · ${loc(rv.role.name, lang)}${rv.vacant ? (zh ? '（空缺）' : ' (Vacant)') : ''}`,
                })),
              ]}
            />
          </Field>
        </div>

        <AgentConfigEditor value={config} onChange={setConfig} compact onGeneratePrompt={generatePrompt} />

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 8, borderTop: '1px solid var(--ds-border)' }}>
          <Button variant="ghost" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
          <Button disabled={!name.trim()} onClick={() => { create('profile') }}>{zh ? '仅创建' : 'Create'}</Button>
          <Button variant="accent" disabled={!name.trim()} onClick={() => { create('dm') }}>{zh ? '创建并进入私聊' : 'Create & message'}</Button>
        </div>
      </div>
    </Sheet>
  )
}
