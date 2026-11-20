/**
 * Space chat (D5): channel list, thread (P26: people in bubbles, agents as plain full-width text with a violet-ringed
 * square avatar), composer (P27) with an @ mention picker, message to task, reassign / freeze / escalate bus cards,
 * and create channel (be-gap). On phones the channel list and the thread are separate pages.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Avatar, AvatarStack, Button, Dialog, EmptyState, Field, IconArrowRight, IconBot, IconChat, IconCheckCircle, IconMore, IconPaperclip, IconPlus, IconSend, IconShield, IconSparkle, MemberPicker, Menu, Notice, SkeletonRows, TextArea, TextInput, Tooltip, cx, toast, Sheet, type MemberOption } from '../../ds/index.ts'
import { actions, isRemoteError, usePeople, useStore, type Channel, type ChannelMessage, type Person } from '../../store/index.ts'
import { formatDate, loc, relativeTime, t as tr, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import './i18n.ts'
import css from './chat.module.css'

const chName = (c: Channel, lang: 'en' | 'zh'): string => (typeof c.name === 'string' ? c.name : c.name[lang])
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function useNarrow(): boolean {
  const [n, setN] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => { const q = window.matchMedia('(max-width: 900px)'); const f = (): void => { setN(q.matches) }; q.addEventListener('change', f); return () => { q.removeEventListener('change', f) } }, [])
  return n
}

function reportSend(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  toast({ title: tr('chat.error.send'), body: tr(`chat.error.${kind === 'error' ? 'generic' : kind}`), tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: tr('chat.retry'), onClick: retry } } : {}) })
}

/** Renders message text with @mentions as chips. */
function Body({ text, people }: { text: string; people: Person[] }) {
  const lang = useLang()
  const parts = useMemo(() => {
    const names = people.flatMap((p) => (typeof p.name === 'string' ? [p.name] : [p.name.en, p.name.zh])).filter(Boolean).sort((a, b) => b.length - a.length)
    if (names.length === 0) return [text]
    return text.split(new RegExp(`(@(?:${names.map(esc).join('|')}))`, 'g'))
  }, [text, people])
  void lang
  return <>{parts.map((p, i): ReactNode => (p.startsWith('@') && i % 2 === 1 ? <span key={i} className={css.mention}>{p}</span> : p))}</>
}

function MessageView({ m, prev, people, tasks, onTask, onBus, newFrom }: { m: ChannelMessage; prev: ChannelMessage | undefined; people: Person[]; tasks: Record<string, { key: string }>; onTask: (m: ChannelMessage) => void; onBus: (kind: 'reassign' | 'freeze' | 'escalate', m: ChannelMessage) => void; newFrom: boolean }) {
  const t = useT()
  const lang = useLang()
  const meId = useStore((s) => s.meId)
  const [menu, setMenu] = useState(false)
  const author = people.find((p) => p.id === m.authorId)
  const name = author ? loc(author.name, lang) : '?'
  const isMe = m.authorId === meId
  const isAgent = author?.kind === 'agent'
  const collapsed = prev && prev.authorId === m.authorId && m.at - prev.at < 5 * 60_000 && !newFrom && !m.card
  const day = (ts: number): string => new Date(ts).toDateString()
  const showDay = !prev || day(prev.at) !== day(m.at)
  const today = new Date()
  const dayLabel = day(m.at) === today.toDateString() ? t('chat.today') : day(m.at) === new Date(today.getTime() - 86400_000).toDateString() ? t('chat.yesterday') : formatDate(m.at, 'long')
  const task = m.taskId ? tasks[m.taskId] : undefined
  const body = loc(m.body, lang)
  const toName = (id: string | undefined): string => { const p = people.find((x) => x.id === id); return p ? loc(p.name, lang) : '' }
  const bus = isAgent && !m.card
  return (
    <>
      {showDay && <div className={css.day} role="separator"><span>{dayLabel}</span></div>}
      {newFrom && <div className={css.newDivider} role="separator"><span>{t('chat.newMessages')}</span></div>}
      <div className={cx(css.msg, isMe && css.me, isAgent && css.agent, collapsed && css.collapsed)} data-msg={m.id} data-kind={isAgent ? 'agent' : 'human'}>
        {!isMe && (collapsed ? <span className={css.avatarGap} /> : <Avatar kind={author?.kind ?? 'human'} name={name} size={28} />)}
        <div className={css.msgMain}>
          {!collapsed && !isMe && <div className={css.msgHead}><strong>{name}</strong>{isAgent && <span className={css.agentTag}><IconBot size={11} />{t('chat.agent')}</span>}<time>{formatDate(m.at, 'time')}</time></div>}
          <div className={css.bubble}><Body text={body} people={people} /></div>
          {task && <button type="button" className={css.taskChip} onClick={() => { navigate(`/work/task/${m.taskId ?? ''}`) }}><IconCheckCircle size={12} />{t('chat.taskChip', { key: task.key })}<IconArrowRight size={12} /></button>}
          {m.card && (
            <div className={css.busCard} data-kind={m.card.kind}>
              <span className={css.busIcon}>{m.card.kind === 'freeze' ? <IconShield size={14} /> : <IconSparkle size={14} />}</span>
              <div className={css.busText}>
                <strong>{m.card.kind === 'freeze' ? t('chat.card.freeze') : t(`chat.card.${m.card.kind}`, { who: toName(m.card.toId) })}</strong>
                {m.card.reason && <span>{t('chat.card.reason', { r: loc(m.card.reason, lang) })}</span>}
              </div>
              <Button size="sm" variant="ghost" onClick={() => { navigate(ROUTES.inbox) }}>{t('chat.card.openInbox')}</Button>
            </div>
          )}
        </div>
        <div className={css.tools} data-open={menu || undefined}>
          {!m.taskId && <Tooltip label={t('chat.makeTask')}><Button size="sm" variant="ghost" iconOnly icon={<IconCheckCircle size={14} />} aria-label={t('chat.makeTask')} onClick={() => { onTask(m) }} /></Tooltip>}
          {bus && (
            <Menu open={menu} onClose={() => { setMenu(false) }} side="bottom" align="end" onSelect={(id) => { setMenu(false); onBus(id as 'reassign' | 'freeze' | 'escalate', m) }}
              anchor={<Button size="sm" variant="ghost" iconOnly icon={<IconMore size={14} />} aria-label={t('chat.agentActions')} aria-haspopup="menu" onClick={() => { setMenu((o) => !o) }} />}
              items={[{ id: 'reassign', label: t('chat.reassign') }, { id: 'escalate', label: t('chat.escalate') }, { type: 'separator', id: 's' }, { id: 'freeze', label: t('chat.freeze'), danger: true }]} />
          )}
        </div>
      </div>
    </>
  )
}

function Composer({ channel, people, disabled, onSend }: { channel: Channel; people: Person[]; disabled: boolean; onSend: (text: string, mentions: Person[]) => Promise<void> }) {
  const t = useT()
  const lang = useLang()
  const meId = useStore((s) => s.meId)
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { setText('') }, [channel.id])
  const before = text.slice(0, caret)
  const m = /(?:^|\s)@([^\s@]*)$/.exec(before)
  const q = m?.[1]?.toLowerCase()
  const cands = useMemo(() => (q === undefined ? [] : people.filter((p) => p.id !== meId && (channel.memberIds.includes(p.id) || true) && loc(p.name, lang).toLowerCase().includes(q)).slice(0, 6)), [q, people, meId, channel.memberIds, lang])
  const open = q !== undefined && !disabled
  useEffect(() => { setActive(0) }, [q])
  const insert = (p: Person): void => {
    const start = caret - (m?.[1]?.length ?? 0) - 1
    const next = `${text.slice(0, start)}@${loc(p.name, lang)} ${text.slice(caret)}`
    const pos = start + loc(p.name, lang).length + 2
    setText(next)
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(pos, pos); setCaret(pos) })
  }
  const send = async (): Promise<void> => {
    const body = text.trim()
    if (!body || busy || disabled) return
    setBusy(true)
    const mentioned = people.filter((p) => p.kind === 'agent' && body.includes(`@${loc(p.name, lang)}`))
    try { await onSend(body, mentioned); setText('') } finally { setBusy(false); ref.current?.focus() }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (open && cands.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % cands.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a + cands.length - 1) % cands.length); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const c = cands[active]; if (c) insert(c); return }
      if (e.key === 'Escape') { e.preventDefault(); setCaret(0); return }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
  }
  return (
    <div className={css.composerWrap}>
      {disabled && <Notice tone="warn">{t('chat.offline.composer')}</Notice>}
      <div className={css.composer} data-disabled={disabled || undefined}>
        {open && (
          <div className={css.mentions} role="listbox" aria-label={t('chat.mention.title')}>
            {cands.length === 0 ? <p className={css.noMatch}>{t('chat.mention.empty')}</p> : cands.map((p, i) => (
              <div key={p.id} role="option" aria-selected={i === active} className={cx(css.mentionRow, i === active && css.mentionOn)} onMouseDown={(e) => { e.preventDefault(); insert(p) }} onMouseMove={() => { setActive(i) }}>
                <Avatar kind={p.kind} name={loc(p.name, lang)} size={20} /><span>{loc(p.name, lang)}</span><span className={css.mentionRole}>{p.kind === 'agent' ? t('chat.mention.agent') : loc(p.title, lang)}</span>
              </div>
            ))}
          </div>
        )}
        <textarea ref={ref} className={css.input} rows={1} value={text} disabled={disabled} placeholder={t('chat.placeholder', { name: chName(channel, lang) })} aria-label={t('chat.placeholder', { name: chName(channel, lang) })}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px` }}
          onSelect={(e) => { setCaret(e.currentTarget.selectionStart) }} onKeyDown={onKey} />
        <div className={css.composerBar}>
          <Tooltip label={t('chat.attach')}><Button size="sm" variant="ghost" iconOnly icon={<IconPaperclip size={14} />} aria-label={t('chat.attach')} disabled={disabled} /></Tooltip>
          <Button size="sm" variant="ghost" iconOnly aria-label={t('chat.mention.title')} disabled={disabled} onClick={() => { const pos = ref.current?.selectionStart ?? text.length; const n = `${text.slice(0, pos)}@${text.slice(pos)}`; setText(n); setCaret(pos + 1); requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(pos + 1, pos + 1) }) }}>@</Button>
          <span className={css.grow} />
          <Button size="sm" variant="primary" iconOnly icon={<IconSend size={14} />} aria-label={t('chat.send')} loading={busy} disabled={!text.trim() || disabled} onClick={() => { void send() }} />
        </div>
      </div>
      <p className={css.hintLine}>{t('chat.hint')}</p>
    </div>
  )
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

type Bus = { kind: 'reassign' | 'freeze' | 'escalate'; m: ChannelMessage } | null

export function SpaceChatScreen({ params }: ScreenProps) {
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
  const creating = location.hash.includes('/chat/new')
  const channels = useMemo(() => (state === 'empty' ? [] : allChannels.filter((c) => c.spaceId === spaceId && !c.deletedAt)), [allChannels, spaceId, state])
  const id = params['id']
  const channel = channels.find((c) => c.id === id)
  const messages = useMemo(() => allMessages.filter((m) => m.channelId === id && !m.deletedAt).sort((a, b) => a.at - b.at), [allMessages, id])
  const taskMap = useMemo(() => Object.fromEntries(tasks.map((x) => [x.id, { key: x.key }])), [tasks])
  const [typing, setTyping] = useState<Person | null>(null)
  const [bus, setBus] = useState<Bus>(null)
  const [toId, setToId] = useState('')
  const [busBusy, setBusBusy] = useState(false)
  const unreadAtOpen = useRef<{ id?: string; n: number }>({ n: 0 })
  const scroller = useRef<HTMLDivElement>(null)
  if (channel && unreadAtOpen.current.id !== channel.id) unreadAtOpen.current = { id: channel.id, n: channel.unread }

  useEffect(() => { if (!id && !narrow && !creating && channels[0] && state !== 'loading') navigate(`/chat/${channels[0].id}`, { replace: true }) }, [id, narrow, creating, channels, state])
  useEffect(() => { if (channel && channel.unread > 0) void actions.chatExt.markRead(channel.id) }, [channel?.id, channel?.unread]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight }, [id, messages.length, typing])

  const send = async (body: string, mentioned: Person[]): Promise<void> => {
    if (!channel) return
    try {
      await actions.chatPage.post(channel.id, body)
      const agent = mentioned[0]
      if (agent) { setTyping(agent); setTimeout(() => { void actions.chatExt.agentReply(channel.id, agent.id).finally(() => { setTyping(null) }) }, 1500) }
    } catch (e) { reportSend(e, () => { void send(body, mentioned) }); throw e }
  }
  const toTask = async (m: ChannelMessage): Promise<void> => {
    try { const task = await actions.chatExt.toTask(m.id); toast({ title: t('chat.taskMade', { key: task.key }), tone: 'success', action: { label: t('chat.openTask'), onClick: () => { navigate(`/work/task/${task.id}`) } } }) } catch (e) { reportSend(e) }
  }
  const runBus = async (): Promise<void> => {
    if (!bus) return
    setBusBusy(true)
    try {
      if (bus.kind === 'reassign') await actions.chatPage.reassign(bus.m.id, toId)
      else if (bus.kind === 'escalate') await actions.chatPage.escalate(bus.m.id, toId)
      else await actions.chatPage.freeze(bus.m.id)
      setBus(null); setToId('')
    } catch (e) { reportSend(e) } finally { setBusBusy(false) }
  }
  const authorOf = (m: ChannelMessage): Person | undefined => people.find((p) => p.id === m.authorId)
  const humans: MemberOption[] = people.filter((p) => p.kind === 'human' && p.id !== meId).map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: loc(p.title, lang) }))
  const everyone: MemberOption[] = people.filter((p) => p.id !== meId).map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: p.kind === 'agent' ? t('chat.agent') : loc(p.title, lang) }))
  const busAgent = bus ? authorOf(bus.m) : undefined

  const list = (
    <nav className={css.channels} aria-label={t('chat.channels')}>
      <div className={css.chHead}><h2>{t('chat.channels')}</h2><Tooltip label={t('chat.newChannel')}><Button size="sm" variant="ghost" iconOnly icon={<IconPlus size={14} />} aria-label={t('chat.newChannel')} onClick={() => { navigate(ROUTES.chat + '/new') }} /></Tooltip></div>
      {channels.length === 0 ? <p className={css.noMatch}>{t('chat.empty.title')}</p> : channels.map((c) => (
        <a key={c.id} href={`#/chat/${c.id}`} className={cx(css.chRow, c.id === id && css.chOn)} aria-current={c.id === id ? 'page' : undefined}>
          <span className={css.hash} aria-hidden="true">#</span><span className={css.chName}>{chName(c, lang)}</span>
          {c.unread > 0 && <span className={css.unread} aria-label={t('chat.unread', { n: c.unread })}>{c.unread}</span>}
        </a>
      ))}
    </nav>
  )

  const members = channel ? people.filter((p) => channel.memberIds.includes(p.id)) : []
  const thread = channel ? (
    <section className={css.thread} aria-label={`#${chName(channel, lang)}`}>
      <header className={css.tHead}>
        {narrow && <Button size="sm" variant="ghost" onClick={() => { navigate(ROUTES.chat) }}>{t('chat.back')}</Button>}
        <div className={css.tTitle}><h2><span aria-hidden="true">#</span>{chName(channel, lang)}</h2><p>{loc(channel.topic, lang) || t('chat.noTopic')}</p></div>
        <AvatarStack people={members.map((p) => ({ kind: p.kind, name: loc(p.name, lang) }))} max={4} size={24} />
        <span className={css.memberCount}>{t('chat.members', { n: members.length })}</span>
      </header>
      <div className={css.scroll} ref={scroller}>
        {messages.length === 0 ? <EmptyState icon={<IconChat size={20} />} title={t('chat.empty.thread')} body={t('chat.empty.threadBody')} /> : (
          <div className={css.msgs}>
            {messages.map((m, i) => <MessageView key={m.id} m={m} prev={messages[i - 1]} people={people} tasks={taskMap} onTask={(x) => { void toTask(x) }} onBus={(kind, x) => { setBus({ kind, m: x }); setToId('') }} newFrom={unreadAtOpen.current.n > 0 && i === messages.length - unreadAtOpen.current.n && messages[i]?.authorId !== meId} />)}
            {typing && <div className={css.typing} role="status"><Avatar kind={typing.kind} name={loc(typing.name, lang)} size={24} /><span>{t('chat.typing', { who: loc(typing.name, lang) })}</span><i /><i /><i /></div>}
          </div>
        )}
      </div>
      <Composer channel={channel} people={people} disabled={state === 'offline'} onSend={send} />
    </section>
  ) : (
    <EmptyState icon={<IconChat size={20} />} title={id ? t('chat.notFound') : t('chat.pick.title')} body={id ? t('chat.notFoundBody') : t('chat.pick.body')} />
  )

  const showList = !narrow || !id
  const showThread = !narrow || !!id
  return (
    <Page title={t('chat.title')} width="wide" className={css.page ?? ''}>
      <StateGate isEmpty={channels.length === 0} skeleton={<SkeletonRows rows={8} avatar label={t('common.loading')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('chat.perm.who')}
        empty={<EmptyState icon={<IconChat size={20} />} title={t('chat.empty.title')} body={t('chat.empty.body')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.chat + '/new') }}>{t('chat.newChannel')}</Button>} />}>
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
    </Page>
  )
}

void relativeTime
