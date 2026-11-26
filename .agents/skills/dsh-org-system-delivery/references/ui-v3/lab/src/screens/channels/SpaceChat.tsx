/**
 * Unified Messages Screen (`#/chat` & `#/chat/:id`):
 * Unifies two conversation modes in one clean surface (separate from native `#/session/*` Work Sessions):
 *   1. Group Channels (`#general`, `#releases`, etc.): multi-user + multi-agent rooms with `@mention` routing.
 *   2. Direct Messages (`#/chat/dm-<targetId>`): 1:1 persistent chats with any Agent or Human member;
 *      messages to an Agent DM partner automatically trigger an agent reply without needing `@mention`,
 *      and can escalate in one click to a native Work Session when code/tool execution is needed.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Avatar, AvatarStack, Button, Dialog, EmptyState, Field, IconCheckCircle, IconMore, IconPlus, MemberPicker, Menu, Notice, Sheet, SkeletonRows, TextArea, TextInput, Tooltip, cx, toast, type MemberOption } from '../../ds/index.ts'
import { actions, isRemoteError, usePeople, useStore, type Channel, type ChannelMessage, type Person } from '../../store/index.ts'
import { loc, t as tr, useLang, useT } from '../../i18n/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { openPeek } from '../../app/SidePeek.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { ChatView, type Speaker } from '../../domain/ui-chat/ChatView.tsx'
import { InputBar, type ChannelPerson } from '../../domain/ui-conversation/InputBar.tsx'
import { ApprovalPanel } from '../../domain/ui-approval/ApprovalPanel.tsx'
import { ChildTranscript } from '../../domain/ui-subagent/ChildTranscript.tsx'
import { convActions, convCore, type Conv, type Item } from '../../store/domains/conversation.ts'
import { openRuns, runConvOf, runIdOf, startAgentRun } from '../../store/domains/channelRuns.ts'
import { dmPartnerIdOf, ensureDirectMessage, isDmChannel, openDirectMessage } from './dmHelper.ts'
import './i18n.ts'
import '../conversation/i18nV5.ts'
import css from './chat.module.css'

const CH_HUES = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet', 'emerald'] as const
const chName = (c: Channel, lang: 'en' | 'zh'): string => (typeof c.name === 'string' ? c.name : c.name[lang])

function useNarrow(): boolean {
  const [n, setN] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => { const q = window.matchMedia('(max-width: 900px)'); const f = (): void => { setN(q.matches) }; q.addEventListener('change', f); return () => { q.removeEventListener('change', f) } }, [])
  return n
}

function reportSend(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  toast({ title: tr('chat.error.send'), body: tr(`chat.error.${kind === 'error' ? 'generic' : kind}`), tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: tr('chat.retry'), onClick: retry } } : {}) })
}

function CreateChannel({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const channels = useStore((s) => s.c.channels)
  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(''); setTopic(''); setMembers([]); setTouched(false) } }, [open])
  const slug = name.trim()
  const err = !touched ? undefined : slug === '' ? t('chat.create.nameEmpty') : !/^[a-z0-9][a-z0-9-]{0,31}$/.test(slug) ? t('chat.create.nameFormat') : channels.some((c) => !c.deletedAt && chName(c, 'en') === slug) ? t('chat.create.nameTaken') : undefined
  const options: MemberOption[] = people.map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: p.kind === 'agent' ? t('chat.agent') : loc(p.title, lang) }))
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(slug) || channels.some((c) => !c.deletedAt && chName(c, 'en') === slug) || busy) return
    setBusy(true)
    try { const c = await actions.chatExt.createChannel({ name: slug, topic, memberIds: members }); toast({ title: t('chat.created', { name: slug }), tone: 'success' }); onCreated(c.id) } catch (e) { reportSend(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={t('chat.create.title')} subtitle={t('chat.create.subtitle')} width={480}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('chat.create.submit')}</Button></>}>
      <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label={t('chat.create.name')} help={t('chat.create.nameHelp')} error={err} required><TextInput autoFocus value={name} invalid={err != null} icon={<span aria-hidden="true">#</span>} onChange={(e) => { setName(e.target.value.toLowerCase()) }} onBlur={() => { setTouched(true) }} /></Field>
        <Field label={t('chat.create.topic')} help={t('chat.create.topicHelp')}><TextArea rows={2} value={topic} onChange={(e) => { setTopic(e.target.value) }} /></Field>
        <Field label={t('chat.create.members')}><MemberPicker multiple people={options} value={members} onChange={setMembers} placeholder={t('chat.pickPerson')} aria-label={t('chat.create.members')} /></Field>
        <button type="submit" hidden />
      </form>
    </Sheet>
  )
}

type Bus = { kind: 'reassign' | 'freeze' | 'escalate'; agentId: string; messageId: string } | null

export function SpaceChatScreen({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const state = useScreenState()
  const narrow = useNarrow()
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const spaceId = useStore((s) => s.currentSpaceId)
  const allChannels = useStore((s) => s.c.channels)
  const allMessages = useStore((s) => s.c.messages)
  const tasks = useStore((s) => s.c.tasks)
  const convs = useSyncExternalStore(convCore.subscribe, () => convCore.convs)
  const liveSnap = useSyncExternalStore(convCore.subscribe, () => convCore.liveSnap)
  const creating = location.hash.includes('/chat/new')
  const channels = useMemo(() => (state === 'empty' ? [] : allChannels.filter((c) => c.spaceId === spaceId && !c.deletedAt)), [allChannels, spaceId, state])
  const groupChannels = useMemo(() => channels.filter((c) => !isDmChannel(c)), [channels])
  const dmChannels = useMemo(() => channels.filter((c) => isDmChannel(c)), [channels])
  const dmContacts = useMemo(() => {
    const others = people.filter((p) => p.id !== meId)
    return [...others].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'agent' ? -1 : 1))
  }, [people, meId])

  const id = params['id']
  useEffect(() => {
    if (id && id.startsWith('dm-') && !channels.some((c) => c.id === id) && state !== 'empty') {
      ensureDirectMessage(id.slice(3))
    }
  }, [id, channels, state])

  const channel = channels.find((c) => c.id === id)
  const isDm = channel ? isDmChannel(channel) : Boolean(id?.startsWith('dm-'))
  const dmPartnerId = channel && isDm ? dmPartnerIdOf(channel, meId) : id?.startsWith('dm-') ? id.slice(3) : undefined
  const dmPartner = dmPartnerId ? people.find((p) => p.id === dmPartnerId) : undefined

  const runId = query.get('run')
  const [target, setTarget] = useState<string | null>(null)
  const [bus, setBus] = useState<Bus>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [toId, setToId] = useState('')
  const [busBusy, setBusBusy] = useState(false)

  useEffect(() => { if (!id && !narrow && !creating && groupChannels[0] && state !== 'loading') navigate(`/chat/${groupChannels[0].id}`, { replace: true }) }, [id, narrow, creating, groupChannels, state])
  useEffect(() => { if (channel && channel.unread > 0) void actions.chatExt.markRead(channel.id) }, [channel?.id, channel?.unread])
  useEffect(() => { setTarget(null) }, [id])

  const title: { en: string; zh: string } = useMemo(() => {
    if (isDm && dmPartner) {
      return { en: loc(dmPartner.name, 'en'), zh: loc(dmPartner.name, 'zh') }
    }
    return channel ? { en: '#' + chName(channel, 'en'), zh: '#' + chName(channel, 'zh') } : { en: '', zh: '' }
  }, [isDm, dmPartner, channel])

  const messages = useMemo(() => allMessages.filter((m) => m.channelId === id && !m.deletedAt).sort((a, b) => a.at - b.at), [allMessages, id])
  const speakers = useMemo(() => Object.fromEntries(people.map((p): [string, Speaker] => [p.id, { id: p.id, name: loc(p.name, lang), kind: p.kind }])), [people, lang])
  const taskKeys = useMemo(() => Object.fromEntries(tasks.map((x) => [x.id, x.key])), [tasks])

  const timeline = useMemo(() => {
    const items: Item[] = []
    const runByItem: Record<string, string> = {}
    const byId: Record<string, ChannelMessage> = {}
    const add = (rid: string, conv: Conv, agent: string): void => { for (const it of conv.items) { items.push({ ...it, authorId: it.authorId ?? agent } as Item); runByItem[it.id] = rid } }
    for (const m of messages) {
      byId[m.id] = m
      const author = people.find((p) => p.id === m.authorId)
      if (author?.kind === 'agent' || (!author && m.runId)) {
        const rid = runIdOf(m)
        add(rid, runConvOf(m, title), m.authorId)
        if (m.card) items.push({ id: m.id + '-card', kind: 'notice', tone: 'info', at: m.at + 2, authorId: m.authorId, text: m.card.kind === 'freeze' ? { en: tr('chat.card.freeze'), zh: tr('chat.card.freeze') } : { en: m.card.kind === 'escalate' ? `Escalated to ${nameOf(people, m.card.toId, 'en')}` : `Reassigned to ${nameOf(people, m.card.toId, 'en')}`, zh: m.card.kind === 'escalate' ? `已升级给${nameOf(people, m.card.toId, 'zh')}` : `已重新分配给${nameOf(people, m.card.toId, 'zh')}` } })
        continue
      }
      items.push({ id: m.id, kind: 'user', text: m.body, at: m.at, authorId: m.authorId })
    }
    if (id) {
      for (const r of openRuns(id)) {
        const start = items.length
        add(r.id, r.conv, r.conv.extra.flow?.params['agent'] ?? '')
        const block = items.splice(start)
        const atOf = (x: Item): number | undefined => ('at' in x ? x.at : undefined)
        const first = block.map(atOf).find((v) => v !== undefined) ?? Infinity
        const at = items.findIndex((x) => (atOf(x) ?? -Infinity) > first)
        items.splice(at < 0 ? items.length : at, 0, ...block)
      }
    }
    return { items, runByItem, byId }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, people, id, convs, liveSnap, lang, title])

  const pendingRun = useMemo(() => (id ? openRuns(id).flatMap((r) => { const a = r.conv.items.find((i): i is Extract<Item, { kind: 'approval' }> => i.kind === 'approval' && i.req.state === 'pending'); return a ? [{ runId: r.id, item: a, agent: r.conv.extra.flow?.params['agent'] ?? '' }] : [] })[0] : undefined), [id, convs])
  const live = liveSnap !== '' && openRuns(id ?? '').some((r) => convCore.live.has(r.id))
  const channelPeople: ChannelPerson[] = (channel ? people.filter((p) => channel.memberIds.includes(p.id) && p.id !== meId) : []).map((p) => ({ id: p.id, name: loc(p.name, lang), kind: p.kind, ...(p.kind === 'agent' ? { role: t('chat.agent') } : p.title ? { role: loc(p.title, lang) } : {}) }))

  const send = async (text: string): Promise<void> => {
    if (!channel) return
    if (isDm && dmPartner) {
      try {
        await actions.chatPage.post(channel.id, text)
        if (dmPartner.kind === 'agent') {
          void startAgentRun(channel.id, dmPartner.id, text, { en: title.en, zh: title.zh })
        }
      } catch (e) { reportSend(e, () => { void send(text) }) }
      return
    }
    const explicit = channelPeople.find((p) => p.id === target)
    const inline = !explicit ? channelPeople.find((p) => p.kind === 'agent' && (text.includes(`@${p.name}`) || text.toLowerCase().includes(`@${p.name.toLowerCase()}`))) : undefined
    const to = explicit ?? inline
    const body = explicit ? `@${explicit.name} ${text}` : text
    try {
      await actions.chatPage.post(channel.id, body)
      setTarget(null)
      if (to?.kind === 'agent') void startAgentRun(channel.id, to.id, text, { en: title.en, zh: title.zh })
    } catch (e) { reportSend(e, () => { void send(text) }) }
  }

  const toTask = async (m: ChannelMessage): Promise<void> => {
    try { const task = await actions.chatExt.toTask(m.id); toast({ title: t('chat.taskMade', { key: task.key }), tone: 'success', action: { label: t('chat.openTask'), onClick: () => { navigate(`/work/task/${task.id}`) } } }) } catch (e) { reportSend(e) }
  }
  const runBus = async (): Promise<void> => {
    if (!bus) return
    setBusBusy(true)
    try {
      if (bus.kind === 'reassign') await actions.chatPage.reassign(bus.messageId, toId)
      else if (bus.kind === 'escalate') await actions.chatPage.escalate(bus.messageId, toId)
      else await actions.chatPage.freeze(bus.messageId)
      setBus(null); setToId('')
    } catch (e) { reportSend(e) } finally { setBusBusy(false) }
  }
  const humans: MemberOption[] = people.filter((p) => p.kind === 'human' && p.id !== meId).map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: loc(p.title, lang) }))
  const everyone: MemberOption[] = people.filter((p) => p.id !== meId).map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: p.kind === 'agent' ? t('chat.agent') : loc(p.title, lang) }))
  const busAgent = bus ? people.find((p) => p.id === bus.agentId) : undefined

  const list = (
    <nav className={css.channels} aria-label={zh ? '群组频道与私聊' : 'Channels & Direct Messages'}>
      <div className={css.chHead}>
        <h2>{zh ? '群组频道' : 'Channels'}</h2>
        <Tooltip label={t('chat.newChannel')}>
          <Button size="sm" variant="ghost" iconOnly icon={<IconPlus size={14} />} aria-label={t('chat.newChannel')} onClick={() => { navigate(ROUTES.chat + '/new') }} />
        </Tooltip>
      </div>
      {groupChannels.length === 0 ? <p className={css.noMatch}>{t('chat.empty.title')}</p> : groupChannels.map((c) => (
        <a key={c.id} href={`#/chat/${c.id}`} className={cx(css.chRow, c.id === id && css.chOn)} aria-current={c.id === id ? 'page' : undefined}>
          <span className={css.hash} aria-hidden="true" style={{ '--hue': `var(--dsx-cat-${CH_HUES[[...c.id].reduce((n, ch) => n + ch.charCodeAt(0), 0) % CH_HUES.length] ?? 'indigo'})` } as React.CSSProperties}>#</span>
          <span className={css.chName}>{chName(c, lang)}</span>
          {c.unread > 0 && <span className={css.unread} aria-label={t('chat.unread', { n: c.unread })}>{c.unread}</span>}
        </a>
      ))}

      <div className={css.chHead} style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--dsx-border-subtle)' }}>
        <h2>{zh ? '私聊（智能体与成员）' : 'Direct messages'}</h2>
      </div>
      {dmContacts.map((p) => {
        const dmId = `dm-${p.id}`
        const dmCh = dmChannels.find((c) => c.id === dmId)
        const active = id === dmId
        const pName = loc(p.name, lang)
        return (
          <button
            key={p.id}
            type="button"
            className={cx(css.chRow, active && css.chOn)}
            style={{ width: '100%', border: 0, background: active ? undefined : 'transparent', cursor: 'pointer', textAlign: 'left' }}
            aria-current={active ? 'page' : undefined}
            onClick={() => { openDirectMessage(p.id) }}
          >
            <Avatar kind={p.kind} name={pName} size={20} />
            <span className={css.chName}>{pName}</span>
            <span style={{ fontSize: 10, color: 'var(--dsx-text-3)', flexShrink: 0 }}>
              {p.kind === 'agent' ? (zh ? '智能体' : 'Agent') : ''}
            </span>
            {(dmCh?.unread ?? 0) > 0 && <span className={css.unread}>{dmCh!.unread}</span>}
          </button>
        )
      })}
    </nav>
  )

  const members = channel ? people.filter((p) => channel.memberIds.includes(p.id)) : []
  const runConv: Conv | undefined = runId ? (convs[runId] ?? (timeline.byId && Object.values(timeline.byId).map((m) => (runIdOf(m) === runId ? runConvOf(m, title) : undefined)).find(Boolean))) : undefined
  const runAgent = runConv ? speakers[runConv.extra.flow?.params['agent'] ?? ''] : undefined
  const partnerName = dmPartner ? loc(dmPartner.name, lang) : ''

  const thread = channel ? (
    runId && runConv && runAgent ? (
      <section className={css.thread} aria-label={loc(title, lang)}>
        <ChildTranscript conv={runConv} live={convCore.live.has(runId)} speaker={runAgent} parentTitle={loc(title, lang)} onBack={() => { navigate(`/chat/${channel.id}`) }} onOpenSession={`/session/new?creator=agent&resident=${runAgent.id}`} />
      </section>
    ) : (
      <section className={css.thread} aria-label={loc(title, lang)}>
        <header className={css.tHead}>
          {narrow && <Button size="sm" variant="ghost" onClick={() => { navigate(ROUTES.chat) }}>{t('chat.back')}</Button>}
          {isDm && dmPartner ? (
            <>
              <Avatar kind={dmPartner.kind} name={partnerName} size={28} />
              <div className={css.tTitle}>
                <h2>{partnerName}</h2>
                <p>
                  {dmPartner.kind === 'agent'
                    ? (zh ? '一对一智能体私聊 · 直接发送消息即可对话' : '1:1 Agent direct message · replies automatically')
                    : (loc(dmPartner.title, lang) || (zh ? '成员私聊' : 'Direct message'))}
                </p>
              </div>
              {dmPartner.kind === 'agent' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Button size="sm" variant="ghost" onClick={() => { openPeek(`/resident/${dmPartner.id}`) }}>
                    {zh ? '智能体配置' : 'Agent config'}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => { navigate(`/session/new?creator=agent&resident=${dmPartner.id}`) }}>
                    {zh ? '发起工作会话' : 'Start Work Session'}
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => { openPeek(`/org?tab=roster&member=${dmPartner.id}`) }}>
                  {zh ? '成员详情' : 'Member details'}
                </Button>
              )}
            </>
          ) : (
            <>
              <div className={css.tTitle}><h2><span aria-hidden="true">#</span>{chName(channel, lang)}</h2><p>{loc(channel.topic, lang) || t('chat.noTopic')}</p></div>
              <AvatarStack people={members.map((p) => ({ kind: p.kind, name: loc(p.name, lang) }))} max={4} size={24} />
              <span className={css.memberCount}>{t('chat.members', { n: members.length })}</span>
            </>
          )}
        </header>
        {messages.length === 0 && timeline.items.length === 0 ? (
          <div className={css.emptyThread}>
            <EmptyState
              illustration="people"
              title={isDm && dmPartner ? (zh ? `与 ${partnerName} 开始私聊` : `Message ${partnerName}`) : t('chat.empty.thread')}
              body={isDm && dmPartner?.kind === 'agent'
                ? (zh ? '直接输入问题或指令即可一对一交流；若需读写代码仓库与终端审批，可点击右上角「发起工作会话」。' : 'Send a message directly to chat 1:1, or start a native Work Session for repo & tool execution.')
                : t('chat.empty.threadBody')}
            />
          </div>
        ) : (
          <ChatView items={timeline.items} live={live} runStart={Date.now()} agent={{ id: dmPartner?.id ?? channel.id, name: isDm && partnerName ? partnerName : chName(channel, lang), kind: 'agent' }} speakers={speakers} meId={meId}
            handlers={{ onOpenFile: () => undefined, onOpenReview: () => undefined, onOpenPlan: () => undefined, onFork: () => undefined, onRetryTool: () => undefined, onOpenHref: (h) => { navigate(h) }, onOpenRun: (sp, itemId) => { const rid = timeline.runByItem[itemId]; if (rid) navigate(`/chat/${channel.id}?run=${rid}`); void sp } }}
            turnTrailing={(sp, itemId) => {
              const m = Object.values(timeline.byId).find((x) => runIdOf(x) === timeline.runByItem[itemId])
              if (!m || sp.kind !== 'agent') return null
              return (
                <span className={css.turnAct}>
                  <Menu open={menuFor === itemId} onClose={() => { setMenuFor(null) }} side="bottom" align="end" onSelect={(k) => { setMenuFor(null); setBus({ kind: k as 'reassign' | 'freeze' | 'escalate', agentId: sp.id, messageId: m.id }); setToId('') }}
                    anchor={<Button size="sm" variant="ghost" iconOnly icon={<IconMore size={14} />} aria-label={t('chat.agentActions')} aria-haspopup="menu" onClick={() => { setMenuFor(menuFor === itemId ? null : itemId) }} />}
                    items={[{ id: 'reassign', label: t('chat.reassign') }, { id: 'escalate', label: t('chat.escalate') }, { type: 'separator', id: 's' }, { id: 'freeze', label: t('chat.freeze'), danger: true }]} />
                </span>
              )
            }}
            userActions={(it) => {
              const m = timeline.byId[it.id]
              if (!m) return null
              return m.taskId
                ? <Button size="sm" variant="ghost" icon={<IconCheckCircle size={14} />} onClick={() => { openPeek(`/work/task/${m.taskId ?? ''}`) }}>{t('chat.taskChip', { key: taskKeys[m.taskId] ?? '' })}</Button>
                : <Tooltip label={t('chat.makeTask')}><Button size="sm" variant="ghost" iconOnly icon={<IconCheckCircle size={14} />} aria-label={t('chat.makeTask')} onClick={() => { void toTask(m) }} /></Tooltip>
            }} />
        )}
        <div className={css.dock} data-disabled={state === 'offline' ? '' : undefined}>
          {state === 'offline' && <Notice tone="warn">{t('chat.offline.composer')}</Notice>}
          {pendingRun
            ? <ApprovalPanel req={pendingRun.item.req} agent={speakers[pendingRun.agent]?.name ?? ''} onDecide={(ok, scope) => { convActions.decideApproval(pendingRun.runId, pendingRun.item.id, ok, scope) }} />
            : <InputBar
                variant="dock"
                live={false}
                planMode={false}
                permission="workspace-write"
                model=""
                effort="medium"
                onPlanMode={() => undefined}
                onPermission={() => undefined}
                onModel={() => undefined}
                onEffort={() => undefined}
                onStop={() => undefined}
                onCommand={() => undefined}
                onSend={(text) => { void send(text) }}
                {...(!isDm ? { channel: { name: chName(channel, lang), people: channelPeople, target, onTarget: setTarget } } : {})}
              />}
          <p className={css.hintLine}>
            {isDm && dmPartner
              ? (zh ? `正在与 ${partnerName} 一对一私聊 · 按 Enter 发送` : `Direct message with ${partnerName} · Press Enter to send`)
              : t('chat.hint')}
          </p>
        </div>
      </section>
    )
  ) : (
    <EmptyState illustration={id ? 'search-none' : 'people'} title={id ? t('chat.notFound') : t('chat.pick.title')} body={id ? t('chat.notFoundBody') : t('chat.pick.body')} />
  )

  const showList = !narrow || !id
  const showThread = !narrow || !!id
  return (
    <div className={css.page}>
      <StateGate isEmpty={groupChannels.length === 0 && dmContacts.length === 0} skeleton={<SkeletonRows rows={8} avatar label={t('common.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('chat.perm.who')}
        empty={<EmptyState illustration="people" title={t('chat.empty.title')} body={t('chat.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.chat + '/new') }}>{t('chat.newChannel')}</Button>} />}>
        <div className={css.shell}>
          {showList && list}
          {showThread && <div className={css.threadCol}>{thread}</div>}
        </div>
      </StateGate>
      <CreateChannel open={creating} onClose={() => { navigate(ROUTES.chat) }} onCreated={(cid) => { navigate(`/chat/${cid}`) }} />
      <Dialog open={bus?.kind === 'freeze'} onClose={() => { setBus(null) }} title={t('chat.freeze.title', { who: busAgent ? loc(busAgent.name, lang) : '' })} description={t('chat.freeze.body', { who: busAgent ? loc(busAgent.name, lang) : '' })}
        footer={<><Button variant="ghost" onClick={() => { setBus(null) }}>{t('common.cancel')}</Button><Button variant="danger" loading={busBusy} onClick={() => { void runBus() }}>{t('chat.freeze.confirm')}</Button></>}><span /></Dialog>
      <Dialog open={bus?.kind === 'reassign' || bus?.kind === 'escalate'} onClose={() => { setBus(null) }} title={bus?.kind === 'escalate' ? t('chat.escalate.title') : t('chat.reassign.title')} description={bus?.kind === 'escalate' ? t('chat.escalate.body') : t('chat.reassign.body')}
        footer={<><Button variant="ghost" onClick={() => { setBus(null) }}>{t('common.cancel')}</Button><Button variant="accent" loading={busBusy} disabled={!toId} onClick={() => { void runBus() }}>{bus?.kind === 'escalate' ? t('chat.escalate.confirm') : t('chat.reassign.confirm')}</Button></>}>
        <Field label={bus?.kind === 'escalate' ? t('chat.escalate.to') : t('chat.reassign.to')}><MemberPicker people={bus?.kind === 'escalate' ? humans : everyone} value={toId} onChange={setToId} placeholder={t('chat.pickPerson')} aria-label={t('chat.pickPerson')} /></Field>
      </Dialog>
    </div>
  )
}

function nameOf(people: Person[], id: string | undefined, lang: 'en' | 'zh'): string {
  const p = people.find((x) => x.id === id)
  return p ? loc(p.name, lang) : ''
}
