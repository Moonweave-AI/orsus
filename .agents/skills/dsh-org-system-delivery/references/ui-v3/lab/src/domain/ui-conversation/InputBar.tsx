/**
 * InputBar (P27): growing composer with attachments, @file / @session references, / commands, plan mode, permission
 * mode, model and effort, send and stop. While the agent works, Enter queues the message. Lands in `ui-conversation`
 * (permission in `ui-permission-presets`, model in `ui-model-selection`, attachments in `ui-attachment`).
 */
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { Avatar, Button, IconArrowUp, IconChevronDown, IconClose, IconPaperclip, IconPlus, IconShield, IconSparkle, Menu, Tooltip, cx } from '../../ds/index.ts'
import { IconFile, IconAt, IconSlash, IconStop, IconDiff, IconImage } from './icons.tsx'
import { useLang, useT } from '../../i18n/index.ts'
import { useStore } from '../../store/index.ts'
import { FS_TREE, MODELS, type Att, type Extra, type Permission } from '../../store/domains/conversation.ts'
import css from './conversation.module.css'

export const PERMISSIONS: Permission[] = ['read-only', 'workspace-write', 'auto-review', 'full-access']
export type CommandId = 'plan' | 'goal' | 'compact' | 'fork' | 'review'
interface Suggestion { id: string; kind: 'file' | 'session' | 'command' | 'person'; label: string; hint?: string; person?: ChannelPerson }

/** A channel member the message can be addressed to. */
export interface ChannelPerson { id: string; name: string; kind: 'human' | 'agent'; role?: string }
/** Channel mode: the composer of a multi-participant conversation. `@` picks the agent to address instead of files and sessions. */
export interface ChannelComposer { name: string; people: ChannelPerson[]; target: string | null; onTarget: (id: string | null) => void }

export interface InputBarProps {
  variant: 'hero' | 'dock'
  live: boolean
  planMode: boolean
  permission: Permission
  model: string
  effort: Extra['effort']
  onPlanMode: (on: boolean) => void
  onPermission: (p: Permission) => void
  onModel: (m: string) => void
  onEffort: (e: Extra['effort']) => void
  onSend: (text: string, atts: Att[]) => void
  onStop: () => void
  onCommand: (c: CommandId) => void
  autoFocus?: boolean
  initialText?: string
  /** Fixed attachments seeded from the hero (e.g. picked before the session exists). */
  hasGoal?: boolean
  channel?: ChannelComposer
}

export function InputBar(p: InputBarProps) {
  const t = useT(); const lang = useLang()
  const sessions = useStore((s) => s.c.sessions.filter((x) => !x.deletedAt))
  const [text, setText] = useState(p.initialText ?? '')
  const [atts, setAtts] = useState<Att[]>([])
  const [trigger, setTrigger] = useState<{ kind: '@' | '/'; q: string } | null>(null)
  const [sel, setSel] = useState(0)
  const [menu, setMenu] = useState<'attach' | 'perm' | 'model' | 'to' | null>(null)
  const [drop, setDrop] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => { if (p.autoFocus) ta.current?.focus() }, [p.autoFocus])
  useEffect(() => { const el = ta.current; if (!el) return; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 200) + 'px' }, [text])

  const suggestions: Suggestion[] = useMemo(() => {
    if (!trigger) return []
    const q = trigger.q.toLowerCase()
    if (p.channel) return p.channel.people.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 6).map((x) => ({ id: x.id, kind: 'person' as const, label: x.name, ...(x.role ? { hint: x.role } : {}), person: x }))
    if (trigger.kind === '/') {
      return (['plan', 'goal', 'compact', 'fork', 'review'] as CommandId[]).filter((c) => c.startsWith(q)).map((c) => ({ id: c, kind: 'command' as const, label: '/' + c, hint: t('conv.cmd.' + c) }))
    }
    const files = FS_TREE.filter((f) => f.kind === 'file' && f.path.toLowerCase().includes(q)).slice(0, 5).map((f) => ({ id: f.path, kind: 'file' as const, label: f.path }))
    const ses = sessions.filter((s) => (typeof s.title === 'string' ? s.title : s.title[lang]).toLowerCase().includes(q)).slice(0, 3).map((s) => ({ id: s.id, kind: 'session' as const, label: typeof s.title === 'string' ? s.title : s.title[lang] }))
    return [...files, ...ses]
  }, [trigger, sessions, lang, t, p.channel])

  const detect = (value: string): void => {
    const m = /(?:^|\s)([@/])([^\s]*)$/.exec(value)
    if (m && (m[1] === '@' || (!p.channel && value.trimStart().startsWith('/')))) { setTrigger({ kind: m[1] as '@' | '/', q: m[2] ?? '' }); setSel(0) } else setTrigger(null)
  }
  const onChange = (v: string): void => { setText(v); detect(v) }
  const choose = (s: Suggestion): void => {
    const stripped = text.replace(/(^|\s)[@/][^\s]*$/, '$1')
    if (s.kind === 'person') { setText(stripped); setTrigger(null); p.channel?.onTarget(s.id); ta.current?.focus(); return }
    if (s.kind === 'command') {
      setTrigger(null)
      if (s.id === 'goal') { setText('/goal '); ta.current?.focus(); return }
      setText(stripped.trimEnd()); p.onCommand(s.id as CommandId); return
    }
    setText(stripped); setTrigger(null)
    setAtts((a) => (a.some((x) => x.name === s.label) ? a : [...a, { id: s.id, kind: s.kind === 'file' ? 'ref-file' : 'ref-session', name: s.label }]))
    ta.current?.focus()
  }
  const addFiles = (list: FileList | File[]): void => {
    const next: Att[] = Array.from(list).slice(0, 6).map((f, i) => ({ id: `${Date.now()}-${i}`, kind: f.type.startsWith('image/') ? 'image' : 'file', name: f.name, size: f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB' }))
    setAtts((a) => [...a, ...next])
  }
  const addDemo = (kind: 'image' | 'file'): void => { setAtts((a) => [...a, { id: String(Date.now()), kind, name: kind === 'image' ? 'screenshot.png' : 'notes.pdf', size: kind === 'image' ? '212 KB' : '1.4 MB' }]) }
  const submit = (): void => {
    const v = text.trim()
    if (!v && atts.length === 0) return
    p.onSend(v, atts)
    setText(''); setAtts([]); setTrigger(null)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (trigger && suggestions.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => (i + 1) % suggestions.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => (i - 1 + suggestions.length) % suggestions.length); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const s = suggestions[sel]; if (s) choose(s); return }
    }
    if (e.key === 'Escape') { if (trigger) { setTrigger(null); e.stopPropagation() } return }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
  }
  const onPaste = (e: ClipboardEvent): void => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files) } }
  const onDrop = (e: DragEvent): void => { e.preventDefault(); setDrop(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files) }
  const canSend = text.trim() !== '' || atts.length > 0
  const permMenu = PERMISSIONS.map((id) => ({ id, label: t('conv.perm.' + id), icon: <IconShield size={14} /> }))
  const people = p.channel?.people ?? []
  const target = people.find((x) => x.id === p.channel?.target)
  const modelItems = [
    { type: 'label' as const, id: 'lm', text: t('conv.model') }, ...MODELS.map((m) => ({ id: 'm:' + m, label: m })),
    { type: 'separator' as const, id: 'sep' }, { type: 'label' as const, id: 'le', text: t('conv.effort') }, ...(['low', 'medium', 'high'] as const).map((e) => ({ id: 'e:' + e, label: t('conv.effort.' + e) })),
  ]
  return (
    <div className={cx(css.composer, p.variant === 'hero' && css.hero)} data-drop={drop ? '' : undefined} onDragOver={(e) => { e.preventDefault(); setDrop(true) }} onDragLeave={() => { setDrop(false) }} onDrop={onDrop}>
      {trigger && suggestions.length > 0 && (
        <div className={css.suggest} role="listbox" aria-label={t(trigger.kind === '@' ? 'conv.ref.title' : 'conv.cmd.title')}>
          <div className={css.sHead}>{t(trigger.kind === '@' ? 'conv.ref.title' : 'conv.cmd.title')}</div>
          {suggestions.map((s, i) => (
            <button key={s.kind + s.id} type="button" role="option" aria-selected={i === sel} className={css.sItem} onMouseEnter={() => { setSel(i) }} onMouseDown={(e) => { e.preventDefault(); choose(s) }}>
              {s.person ? <Avatar kind={s.person.kind} name={s.person.name} size={20} /> : <i>{s.kind === 'command' ? <IconSlash size={14} /> : s.kind === 'file' ? <IconFile size={14} /> : <IconAt size={14} />}</i>}{s.label}{s.hint && <small>{s.hint}</small>}{s.kind === 'session' && <small>{t('conv.ref.session')}</small>}
            </button>
          ))}
        </div>
      )}
      {atts.length > 0 && <div className={css.attRow}>{atts.map((a) => (
        <span key={a.id} className={css.att} data-kind={a.kind}>{a.kind === 'image' ? <IconImage size={12} /> : a.kind === 'ref-session' ? <IconAt size={12} /> : <IconPaperclip size={12} />}<span>{a.name}</span>{a.size && <small>{a.size}</small>}
          <Button iconOnly size="sm" variant="ghost" aria-label={t('conv.remove')} icon={<IconClose size={12} />} onClick={() => { setAtts((x) => x.filter((y) => y.id !== a.id)) }} /></span>))}</div>}
      <textarea ref={ta} className={css.text} rows={1} value={text} placeholder={p.channel ? t(target ? 'chat.placeholderTo' : 'chat.placeholder', { name: target?.name ?? p.channel.name }) : p.live ? t('conv.placeholder.queue') : t(p.planMode ? 'conv.placeholder.plan' : 'conv.placeholder')} aria-label={p.channel ? t('chat.composer', { name: p.channel.name }) : t('conv.composer')}
        onChange={(e) => { onChange(e.target.value) }} onKeyDown={onKey} onPaste={onPaste} />
      <div className={css.bar}>
        <Menu open={menu === 'attach'} onClose={() => { setMenu(null) }} align="start" side="top"
          anchor={<Tooltip label={t('conv.attach')}><Button iconOnly variant="ghost" aria-label={t('conv.attach')} aria-haspopup="menu" icon={<IconPlus size={16} />} onClick={() => { setMenu(menu === 'attach' ? null : 'attach') }} /></Tooltip>}
          items={[{ id: 'upload', label: t('conv.attach.upload'), icon: <IconPaperclip size={14} /> }, { id: 'image', label: t('conv.attach.image'), icon: <IconImage size={14} /> }, { id: 'ref', label: t('conv.attach.ref'), icon: <IconAt size={14} /> }]}
          onSelect={(id) => { setMenu(null); if (id === 'upload') file.current?.click(); else if (id === 'image') addDemo('image'); else { setText((v) => v + '@'); detect(text + '@'); ta.current?.focus() } }} />
        <input ref={file} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
        {p.channel && (
          <Menu open={menu === 'to'} onClose={() => { setMenu(null) }} align="start" side="top" selectedId={p.channel.target ?? '__all'}
            anchor={<button type="button" className={css.chipBtn} aria-haspopup="menu" aria-label={t('chat.to')} onClick={() => { setMenu(menu === 'to' ? null : 'to') }}>{target ? <Avatar kind={target.kind} name={target.name} size={20} /> : <IconAt size={14} />}<span className={css.chipLabel}>{target ? t('chat.toName', { name: target.name }) : t('chat.toEveryone')}</span><IconChevronDown size={12} /></button>}
            items={[{ id: '__all', label: t('chat.toEveryone'), icon: <IconAt size={14} /> }, { type: 'separator' as const, id: 'sp' }, ...people.filter((x) => x.kind === 'agent').map((x) => ({ id: x.id, label: x.name, icon: <Avatar kind="agent" name={x.name} size={20} /> }))]}
            onSelect={(id) => { setMenu(null); p.channel?.onTarget(id === '__all' ? null : id) }} />
        )}
        {!p.channel && <button type="button" className={css.chipBtn} data-collapse aria-label={t('conv.planMode')} title={t('conv.planMode')} aria-pressed={p.planMode} onClick={() => { p.onPlanMode(!p.planMode) }}><IconDiff size={14} /><span className={css.chipLabel}>{t('conv.planMode')}</span></button>}
        {!p.channel && <Menu open={menu === 'perm'} onClose={() => { setMenu(null) }} align="start" side="top" selectedId={p.permission}
          anchor={<button type="button" className={css.chipBtn} data-tone={p.permission === 'full-access' ? 'warn' : undefined} data-collapse="" aria-haspopup="menu" aria-label={t('conv.permission')} onClick={() => { setMenu(menu === 'perm' ? null : 'perm') }}><IconShield size={14} /><span className={css.chipLabel}>{t('conv.perm.' + p.permission)}</span><IconChevronDown size={12} /></button>}
          items={permMenu} onSelect={(id) => { setMenu(null); p.onPermission(id as Permission) }} />}
        <span className={css.spacer} />
        {!p.channel && <Menu open={menu === 'model'} onClose={() => { setMenu(null) }} align="end" side="top" selectedIds={['m:' + p.model, 'e:' + p.effort]}
          anchor={<button type="button" className={css.chipBtn} aria-haspopup="menu" aria-label={t('conv.model')} onClick={() => { setMenu(menu === 'model' ? null : 'model') }}><IconSparkle size={14} /><span className={css.chipLabel}>{p.model}</span><span className={css.effortTag}>{t('conv.effort.' + p.effort)}</span><IconChevronDown size={12} /></button>}
          items={modelItems} onSelect={(id) => { setMenu(null); if (id.startsWith('m:')) p.onModel(id.slice(2)); else p.onEffort(id.slice(2) as Extra['effort']) }} />}
        {p.live && !canSend
          ? <Tooltip label={t('conv.stop')} shortcutKeys={['Esc']}><button type="button" className={css.sendBtn} data-stop="" aria-label={t('conv.stop')} onClick={p.onStop}><IconStop size={14} /></button></Tooltip>
          : <Tooltip label={p.live ? t('conv.queue') : t('conv.send')}><button type="button" className={css.sendBtn} aria-label={p.live ? t('conv.queue') : t('conv.send')} disabled={!canSend} onClick={submit}><IconArrowUp size={16} /></button></Tooltip>}
      </div>
    </div>
  )
}
