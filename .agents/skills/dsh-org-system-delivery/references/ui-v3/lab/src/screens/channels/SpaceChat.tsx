/**
 * Space chat (D5): a channel is a multi-participant conversation. People's messages are conversation user messages; each
 * agent reply is a full assistant turn (identity row, collapsed tool rows, reply, deliverables) with "Open run", which shows
 * that agent's session as a child transcript with lineage. The composer is the conversation InputBar with an @-target picker;
 * an agent that needs approval takes the composer over with the ApprovalPanel. Create channel is a sheet (be-gap).
 * On phones the channel list and the conversation are separate pages.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { AvatarStack, Button, Dialog, EmptyState, Field, IconCheckCircle, IconMore, IconPlus, MemberPicker, Menu, Notice, Sheet, SkeletonRows, TextArea, TextInput, Tooltip, cx, toast, type MemberOption } from '../../ds/index.ts'
import { actions, isRemoteError, usePeople, useStore, type Channel, type ChannelMessage, type Person } from '../../store/index.ts'
import { loc, t as tr, useLang, useT } from '../../i18n/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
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
  const id = params['id']
  const channel = channels.find((c) => c.id === id)
  const runId = query.get('run')
  const [target, setTarget] = useState<string | null>(null)
  const [bus, setBus] = useState<Bus>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [toId, setToId] = useState('')
  const [busBusy, setBusBusy] = useState(false)

  useEffect(() => { if (!id && !narrow && !creating && channels[0] && state !== 'loading') navigate(`/chat/${channels[0].id}`, { replace: true }) }, [id, narrow, creating, channels, state])
  useEffect(() => { if (channel && channel.unread > 0) void actions.chatExt.markRead(channel.id) }, [channel?.id, channel?.unread])
  useEffect(() => { setTarget(null) }, [id])

  const title: { en: string; zh: string } = channel ? { en: '#' + chName(channel, 'en'), zh: '#' + chName(channel, 'zh') } : { en: '', zh: '' }
  const messages = useMemo(() => allMessages.filter((m) => m.channelId === id && !m.deletedAt).sort((a, b) => a.at - b.at), [allMessages, id])
  const speakers = useMemo(() => Object.fromEntries(people.map((p): [string, Speaker] => [p.id, { id: p.id, name: loc(p.name, lang), kind: p.kind }])), [people, lang])
  const taskKeys = useMemo(() => Object.fromEntries(tasks.map((x) => [x.id, x.key])), [tasks])

  // The channel transcript: people's messages as user items, agent replies as their run's items, runs still open at the end.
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
      // A run opened before later messages sits where it started, not at the end.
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
    // convs and liveSnap re-run the memo when a live run changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, people, id, convs, liveSnap, lang])
  const pendingRun = useMemo(() => (id ? openRuns(id).flatMap((r) => { const a = r.conv.items.find((i): i is Extract<Item, { kind: 'approval' }> => i.kind === 'approval' && i.req.state === 'pending'); return a ? [{ runId: r.id, item: a, agent: r.conv.extra.flow?.params['agent'] ?? '' }] : [] })[0] : undefined), [id, convs])
  const live = liveSnap !== '' && openRuns(id ?? '').some((r) => convCore.live.has(r.id))
  const channelPeople: ChannelPerson[] = (channel ? people.filter((p) => channel.memberIds.includes(p.id) && p.id !== meId) : []).map((p) => ({ id: p.id, name: loc(p.name, lang), kind: p.kind, ...(p.kind === 'agent' ? { role: t('chat.agent') } : p.title ? { role: loc(p.title, lang) } : {}) }))

  const send = async (text: string): Promise<void> => {
    if (!channel) return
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
    <nav className={css.channels} aria-label={t('chat.channels')}>
      <div className={css.chHead}><h2>{t('chat.channels')}</h2><Tooltip label={t('chat.newChannel')}><Button size="sm" variant="ghost" iconOnly icon={<IconPlus size={14} />} aria-label={t('chat.newChannel')} onClick={() => { navigate(ROUTES.chat + '/new') }} /></Tooltip></div>
      {channels.length === 0 ? <p className={css.noMatch}>{t('chat.empty.title')}</p> : channels.map((c) => (
        <a key={c.id} href={`#/chat/${c.id}`} className={cx(css.chRow, c.id === id && css.chOn)} aria-current={c.id === id ? 'page' : undefined}>
          <span className={css.hash} aria-hidden="true" style={{ '--hue': `var(--dsx-cat-${CH_HUES[[...c.id].reduce((n, ch) => n + ch.charCodeAt(0), 0) % CH_HUES.length] ?? 'indigo'})` } as React.CSSProperties}>#</span><span className={css.chName}>{chName(c, lang)}</span>
          {c.unread > 0 && <span className={css.unread} aria-label={t('chat.unread', { n: c.unread })}>{c.unread}</span>}
        </a>
      ))}
    </nav>
  )

  const members = channel ? people.filter((p) => channel.memberIds.includes(p.id)) : []
  const runConv: Conv | undefined = runId ? (convs[runId] ?? (timeline.byId && Object.values(timeline.byId).map((m) => (runIdOf(m) === runId ? runConvOf(m, title) : undefined)).find(Boolean))) : undefined
  const runAgent = runConv ? speakers[runConv.extra.flow?.params['agent'] ?? ''] : undefined

  const thread = channel ? (
    runId && runConv && runAgent ? (
      <section className={css.thread} aria-label={`#${chName(channel, lang)}`}>
        <ChildTranscript conv={runConv} live={convCore.live.has(runId)} speaker={runAgent} parentTitle={loc(title, lang)} onBack={() => { navigate(`/chat/${channel.id}`) }} onOpenSession={`/session/new?creator=agent&resident=${runAgent.id}`} />
      </section>
    ) : (
      <section className={css.thread} aria-label={`#${chName(channel, lang)}`}>
        <header className={css.tHead}>
          {narrow && <Button size="sm" variant="ghost" onClick={() => { navigate(ROUTES.chat) }}>{t('chat.back')}</Button>}
          <div className={css.tTitle}><h2><span aria-hidden="true">#</span>{chName(channel, lang)}</h2><p>{loc(channel.topic, lang) || t('chat.noTopic')}</p></div>
          <AvatarStack people={members.map((p) => ({ kind: p.kind, name: loc(p.name, lang) }))} max={4} size={24} />
          <span className={css.memberCount}>{t('chat.members', { n: members.length })}</span>
        </header>
        {messages.length === 0 && timeline.items.length === 0 ? <div className={css.emptyThread}><EmptyState illustration="people" title={t('chat.empty.thread')} body={t('chat.empty.threadBody')} /></div> : (
          <ChatView items={timeline.items} live={live} runStart={Date.now()} agent={{ id: channel.id, name: chName(channel, lang), kind: 'agent' }} speakers={speakers} meId={meId}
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
                ? <Button size="sm" variant="ghost" icon={<IconCheckCircle size={14} />} onClick={() => { navigate(`/work/task/${m.taskId ?? ''}`) }}>{t('chat.taskChip', { key: taskKeys[m.taskId] ?? '' })}</Button>
                : <Tooltip label={t('chat.makeTask')}><Button size="sm" variant="ghost" iconOnly icon={<IconCheckCircle size={14} />} aria-label={t('chat.makeTask')} onClick={() => { void toTask(m) }} /></Tooltip>
            }} />
        )}
        <div className={css.dock} data-disabled={state === 'offline' ? '' : undefined}>
          {state === 'offline' && <Notice tone="warn">{t('chat.offline.composer')}</Notice>}
          {pendingRun
            ? <ApprovalPanel req={pendingRun.item.req} agent={speakers[pendingRun.agent]?.name ?? ''} onDecide={(ok, scope) => { convActions.decideApproval(pendingRun.runId, pendingRun.item.id, ok, scope) }} />
            : <InputBar variant="dock" live={false} planMode={false} permission="workspace-write" model="" effort="medium" onPlanMode={() => undefined} onPermission={() => undefined} onModel={() => undefined} onEffort={() => undefined} onStop={() => undefined} onCommand={() => undefined}
                onSend={(text) => { void send(text) }} channel={{ name: chName(channel, lang), people: channelPeople, target, onTarget: setTarget }} />}
          <p className={css.hintLine}>{t('chat.hint')}</p>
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
      <StateGate isEmpty={channels.length === 0} skeleton={<SkeletonRows rows={8} avatar label={t('common.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('chat.perm.who')}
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
