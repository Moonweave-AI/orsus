/** Command palette (P6): jump to any screen, create things, search store entities, Ask mode stub. */
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { IconBot, IconChat, IconCheckCircle, IconClose, IconFlag, IconKanban, IconSearch, IconSidebar, IconSparkle, IconSun, IconUser, IconZap, IconPlus, type IconProps } from '../ds/index.ts'
import { IconFile } from './_pending/icons.tsx'
import { Avatar, StatusChip, cx, toast } from '../ds/index.ts'
import { shared } from '../shared.ts'
import { actions, usePeople, useStore, type Text } from '../store/index.ts'
import { defineDict, loc, useFormat, useLang, useT } from '../i18n/index.ts'
import { ALL_NAV } from './nav.ts'
import { closePalette, useChrome } from './chrome.ts'
import { getScreens } from './registry.ts'
import { navigate } from './router.ts'
import { ROUTES } from './routes.ts'
import css from './CommandPalette.module.css'

defineDict('shell', {
  'pal.pv.empty': 'Highlight a result to preview it here.', 'pal.pv.open': 'Open', 'pal.pv.route': 'Route', 'pal.pv.assignee': 'Assignee', 'pal.pv.unassigned': 'Unassigned', 'pal.pv.priority': 'Priority', 'pal.pv.due': 'Due', 'pal.pv.status': 'Status',
  'pal.pv.health': 'Health', 'pal.pv.members': 'Members', 'pal.pv.model': 'Model', 'pal.pv.messages': 'Messages', 'pal.pv.updated': 'Updated', 'pal.pv.audience': 'Audience', 'pal.pv.blocks': 'Blocks', 'pal.pv.role': 'Role', 'pal.pv.kind': 'Type',
  'pal.pv.agent': 'Agent', 'pal.pv.human': 'Member', 'pal.pv.run': 'Run action', 'pal.pv.h.on-track': 'On track', 'pal.pv.h.at-risk': 'At risk', 'pal.pv.h.off-track': 'Off track',
  'pal.pv.a.private': 'Only you', 'pal.pv.a.space': 'This Space', 'pal.pv.a.link': 'Anyone with the link', 'pal.pv.nodue': 'No due date',
}, {
  'pal.pv.empty': '高亮一个结果即可在这里预览。', 'pal.pv.open': '打开', 'pal.pv.route': '路径', 'pal.pv.assignee': '负责人', 'pal.pv.unassigned': '未分配', 'pal.pv.priority': '优先级', 'pal.pv.due': '截止', 'pal.pv.status': '状态',
  'pal.pv.health': '健康度', 'pal.pv.members': '成员', 'pal.pv.model': '模型', 'pal.pv.messages': '消息数', 'pal.pv.updated': '更新', 'pal.pv.audience': '可见范围', 'pal.pv.blocks': '内容块', 'pal.pv.role': '角色', 'pal.pv.kind': '类型',
  'pal.pv.agent': '智能体', 'pal.pv.human': '成员', 'pal.pv.run': '执行操作', 'pal.pv.h.on-track': '正常', 'pal.pv.h.at-risk': '有风险', 'pal.pv.h.off-track': '偏离计划',
  'pal.pv.a.private': '仅自己', 'pal.pv.a.space': '此 Space', 'pal.pv.a.link': '知道链接的人', 'pal.pv.nodue': '未设截止',
})

/** Right-hand preview of the highlighted entity: a tinted tile, eyebrow, title, summary, chips and property rows. */
interface Preview { hue: string; icon: ComponentType<IconProps>; eyebrow: string; title: string; body?: string; person?: { kind: 'human' | 'agent'; name: string }; chip?: ReactNode; rows: [string, ReactNode][] }

/**
 * Extension point for the Ask tab body (client-ui-knowledge registers `QuestionMode`) and for quick capture rows
 * (client-ui-home-inbox). Without a registration the built-in sample AskPane is used.
 */
export interface AskModeProps { query: string; setQuery: (q: string) => void; close: () => void }
let askMode: ComponentType<AskModeProps> | null = null
export function registerAskMode(component: ComponentType<AskModeProps>): void { askMode = component }
let captureFn: ((title: string) => Promise<{ key: string }>) | null = null
export function registerCapture(fn: (title: string) => Promise<{ key: string }>): void { captureFn = fn }

type Tab = 'all' | 'jump' | 'create' | 'search' | 'ask'
type Group = 'screens' | 'actions' | 'tasks' | 'projects' | 'people' | 'sessions' | 'pages'
interface Item { id: string; group: Group; icon: ComponentType<IconProps>; title: string; sub?: string; person?: { kind: 'human' | 'agent'; name: string }; preview?: Preview; run: () => void }
const GROUP_HUE: Record<Group, string> = { screens: 'indigo', actions: 'violet', tasks: 'emerald', projects: 'sky', people: 'fuchsia', sessions: 'amber', pages: 'teal' }
const GROUP_KEY: Record<Group, string> = { screens: 'shell.pal.screens', actions: 'shell.pal.actions', tasks: 'shell.pal.tasks', projects: 'shell.pal.projects', people: 'shell.pal.people', sessions: 'shell.pal.sessions', pages: 'shell.pal.pages' }
const match = (q: string, ...hay: string[]): boolean => hay.some((h) => h.toLowerCase().includes(q))

function useItems(query: string, tab: Tab): Item[] {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const people = usePeople()
  const tasks = useStore((s) => s.c.tasks.filter((x) => !x.deletedAt))
  const projects = useStore((s) => s.c.projects)
  const sessions = useStore((s) => s.c.sessions.filter((x) => !x.deletedAt))
  const pages = useStore((s) => s.c.pages.filter((x) => !x.deletedAt))
  return useMemo(() => {
    const q = query.trim().toLowerCase()
    const l = (x: Text) => loc(x, lang)
    const out: Item[] = []
    const go = (to: string) => () => { closePalette(); navigate(to) }
    if (tab === 'all' || tab === 'jump') {
      const seen = new Set<string>()
      for (const n of ALL_NAV) { seen.add(n.route); out.push({ id: 'nav-' + n.id, group: 'screens', icon: n.icon, title: t(n.labelKey), ...(n.shortcut ? { sub: `g ${n.shortcut}` } : {}), preview: { hue: 'indigo', icon: n.icon, eyebrow: t(GROUP_KEY.screens), title: t(n.labelKey), rows: [[t('shell.pal.pv.route'), n.route], ...(n.shortcut ? [[t('shell.pal.hintOpen'), `g ${n.shortcut}`] as [string, ReactNode]] : [])] }, run: go(n.route) }) }
      for (const s of getScreens()) {
        if (s.hidden || s.route.includes(':') || seen.has(s.route)) continue
        if (s.route.startsWith('/entry') || s.route.startsWith('/system') || s.route.endsWith('/new')) continue
        seen.add(s.route)
        out.push({ id: 'scr-' + s.id, group: 'screens', icon: IconFile, title: t(s.title), sub: s.route, preview: { hue: 'indigo', icon: IconFile, eyebrow: t(GROUP_KEY.screens), title: t(s.title), rows: [[t('shell.pal.pv.route'), s.route]] }, run: go(s.route) })
      }
    }
    if (tab === 'all' || tab === 'create') {
      const act = (id: string, icon: ComponentType<IconProps>, title: string, run: () => void): void => { out.push({ id, group: 'actions', icon, title, preview: { hue: 'violet', icon, eyebrow: t(GROUP_KEY.actions), title, body: t('shell.pal.pv.run'), rows: [] }, run: () => { closePalette(); run() } }) }
      act('new-task', IconPlus, t('shell.pal.newTask'), () => { navigate(ROUTES.work + '/new?into=p-inbox') })
      if (captureFn && query.trim()) { const cap = captureFn; const title = query.trim(); act('capture', IconPlus, t('personal.palCapture', { q: title }), () => { void cap(title).then((r) => { toast({ title: t('personal.palCaptured', { key: r.key }), tone: 'success' }) }) }) }
      act('new-project', IconKanban, t('shell.pal.newProject'), () => { navigate(ROUTES.work + '/project/new') })
      act('new-auto', IconZap, t('shell.pal.newAutomation'), () => { navigate(ROUTES.automations + '/new') })
      act('new-session', IconChat, t('shell.pal.newSession'), () => { navigate(ROUTES.newSession) })
      act('new-agent', IconBot, t('org.hireAgent'), () => { navigate('/session/new?creator=hire') })
      act('toggle-sb', IconSidebar, t('shell.pal.toggleSidebar'), () => { shared.prefs.set({ sidebarCollapsed: !shared.prefs.state.sidebarCollapsed }) })
      act('toggle-theme', IconSun, t('shell.pal.toggleTheme'), () => { const dark = document.documentElement.dataset.theme === 'dark'; shared.prefs.set({ theme: dark ? 'light' : 'dark' }) })
    }
    if (tab === 'all' || tab === 'search') {
      if (q) {
        for (const x of tasks) if (match(q, l(x.title), x.key)) {
          const who = people.find((p) => p.id === x.assigneeId)
          out.push({ id: 't-' + x.id, group: 'tasks', icon: IconCheckCircle, title: l(x.title), sub: x.key, preview: { hue: 'emerald', icon: IconCheckCircle, eyebrow: x.key, title: l(x.title), body: l(x.description), chip: <StatusChip status={x.status === 'done' ? 'done' : x.status === 'doing' ? 'running' : x.status === 'review' ? 'needs-you' : x.status === 'cancelled' ? 'archived' : 'queued'} label={t('common.status_' + x.status)} />, rows: [[t('shell.pal.pv.assignee'), who ? l(who.name) : t('shell.pal.pv.unassigned')], [t('shell.pal.pv.priority'), t('common.priority_' + x.priority)], [t('shell.pal.pv.due'), x.due ? f.due(x.due) : t('shell.pal.pv.nodue')]] }, run: go(`/work/task/${x.id}`) })
        }
        for (const x of projects) if (match(q, l(x.name), x.key)) out.push({ id: 'p-' + x.id, group: 'projects', icon: IconFlag, title: l(x.name), sub: x.key, preview: { hue: 'sky', icon: IconFlag, eyebrow: x.key, title: l(x.name), body: l(x.goal), chip: <StatusChip status={x.health === 'on-track' ? 'done' : x.health === 'at-risk' ? 'needs-you' : 'failed'} label={t('shell.pal.pv.h.' + x.health)} />, rows: [[t('shell.pal.pv.members'), String(x.memberIds.length)]] }, run: go(`/work?project=${x.id}`) })
        for (const p of people) if (match(q, l(p.name))) out.push({ id: 'u-' + p.id, group: 'people', icon: p.kind === 'agent' ? IconBot : IconUser, title: l(p.name), person: { kind: p.kind, name: l(p.name) }, sub: p.kind === 'agent' ? t('common.agent') : l(p.title), preview: { hue: 'fuchsia', icon: p.kind === 'agent' ? IconBot : IconUser, eyebrow: p.kind === 'agent' ? t('shell.pal.pv.agent') : t('shell.pal.pv.human'), title: l(p.name), person: { kind: p.kind, name: l(p.name) }, rows: [[t('shell.pal.pv.role'), p.kind === 'agent' ? t('common.agent') : l(p.title) || '—']] }, run: go(`${ROUTES.members}?person=${p.id}`) })
        for (const x of sessions) if (match(q, l(x.title))) out.push({ id: 's-' + x.id, group: 'sessions', icon: IconChat, title: l(x.title), sub: f.rel(x.updatedAt), preview: { hue: 'amber', icon: IconChat, eyebrow: t(GROUP_KEY.sessions), title: l(x.title), chip: <StatusChip status={x.status === 'running' ? 'running' : x.status === 'needs-you' ? 'needs-you' : 'done'} label={t('conv.status.' + (x.status === 'idle' ? 'done' : x.status))} />, rows: [[t('shell.pal.pv.model'), x.model], [t('shell.pal.pv.messages'), String(x.messages.length)], [t('shell.pal.pv.updated'), f.rel(x.updatedAt)]] }, run: go(ROUTES.session(x.id)) })
        for (const x of pages) if (match(q, l(x.title))) out.push({ id: 'g-' + x.id, group: 'pages', icon: IconFile, title: l(x.title), preview: { hue: 'teal', icon: IconFile, eyebrow: t(GROUP_KEY.pages), title: l(x.title), body: x.blocks.filter((b) => b.type === 'p' || b.type === 'quote' || b.type === 'callout').map((b) => l(b.text)).find(Boolean) ?? '', rows: [[t('shell.pal.pv.audience'), t('shell.pal.pv.a.' + x.audience)], [t('shell.pal.pv.blocks'), String(x.blocks.length)], [t('shell.pal.pv.updated'), f.rel(x.updatedAt)]] }, run: go(`/space/page/${x.id}`) })
      }
    }
    const filtered = q ? out.filter((i) => ['tasks', 'projects', 'people', 'sessions', 'pages'].includes(i.group) || match(q, i.title, i.sub ?? '')) : out
    const cap: Partial<Record<Group, number>> = q ? { tasks: 6, projects: 4, people: 5, sessions: 4, pages: 4 } : {}
    const counts: Partial<Record<Group, number>> = {}
    return filtered.filter((i) => { counts[i.group] = (counts[i.group] ?? 0) + 1; return (counts[i.group] as number) <= (cap[i.group] ?? 99) })
  }, [query, tab, lang, people, tasks, projects, sessions, pages, t, f])
}

function PreviewPane({ pv }: { pv: Preview | undefined }) {
  const t = useT()
  if (!pv) return <aside className={css.preview} aria-label={t('shell.pal.pv.empty')}><p className={css.pvEmpty}>{t('shell.pal.pv.empty')}</p></aside>
  const Icon = pv.icon
  return (
    <aside className={css.preview} aria-live="polite">
      <div className={css.pvHead}>
        {pv.person ? <Avatar kind={pv.person.kind} name={pv.person.name} size={40} /> : <span className={css.pvTile} data-hue={pv.hue}><Icon size={20} /></span>}
        <div className={css.pvTitles}><span className={css.pvEyebrow}>{pv.eyebrow}</span><strong className={css.pvTitle}>{pv.title}</strong></div>
      </div>
      {pv.chip && <div className={css.pvChip}>{pv.chip}</div>}
      {pv.body && <p className={css.pvBody}>{pv.body}</p>}
      {pv.rows.length > 0 && <dl className={css.pvRows}>{pv.rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      <div className={css.pvOpen}><kbd>↵</kbd> {t('shell.pal.pv.open')}</div>
    </aside>
  )
}

function AskPane({ q }: { q: string }) {
  const t = useT()
  const lang = useLang()
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; answer?: Text; sources?: { title: Text; id: string }[]; q?: string }>({ status: 'idle' })
  useEffect(() => { setState({ status: 'idle' }) }, [q])
  const run = () => {
    if (!q.trim()) return
    setState({ status: 'loading' })
    actions.knowledgePage.ask(q).then((r) => { setState({ status: 'done', answer: r.answer, sources: r.sources, q: r.question }) }).catch(() => { setState({ status: 'error' }) })
  }
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) run() }; window.addEventListener('keydown', h); return () => { window.removeEventListener('keydown', h) } })
  return (
    <div className={css.ask}>
      {state.status === 'idle' && <p className={css.hint}>{q.trim() ? t('shell.pal.askRun', { q }) : t('shell.pal.askStub')}</p>}
      {state.status === 'loading' && <div className={css.sheen} aria-busy="true" aria-label={t('common.loading')}><i /><i /><i /></div>}
      {state.status === 'error' && <p className={css.hint}>{t('common.errorBody')} <button type="button" className={css.link} onClick={run}>{t('common.retry')}</button></p>}
      {state.status === 'done' && state.answer && (
        <div className={css.answer}>
          <p>{loc(state.answer, lang)}</p>
          <ul className={css.sources}>{state.sources?.map((s) => <li key={s.id}><a href={`#/space/page/${s.id}`} onClick={closePalette}>{loc(s.title, lang)}</a></li>)}</ul>
          <div className={css.askActions}>
            <button type="button" className={css.chipBtn} onClick={() => { void actions.knowledgePage.saveAsPage(q, state.answer as Text).then(() => { toast({ title: t('common.savedToast'), tone: 'success' }); closePalette() }) }}>{t('common.save')}</button>
            <button type="button" className={css.chipBtn} onClick={() => { void actions.homePage.capture(q).then(() => { toast({ title: t('shell.pal.newTask'), tone: 'success' }); closePalette() }) }}>{t('shell.pal.newTask')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

export function CommandPalette() {
  const { palette, paletteMode } = useChrome()
  if (!palette) return null
  return <PaletteDialog key="p" initialTab={paletteMode} />
}

function PaletteDialog({ initialTab }: { initialTab: 'all' | 'ask' }) {
  const t = useT()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const opener = useRef<Element | null>(document.activeElement)
  const items = useItems(query, tab)
  useEffect(() => { input.current?.focus(); const el = opener.current; return () => { if (el instanceof HTMLElement) el.focus({ preventScroll: true }) } }, [])
  useEffect(() => { setActive(0) }, [query, tab])
  useEffect(() => { list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }) }, [active])
  const tabs: [Tab, string][] = [['all', 'shell.pal.all'], ['jump', 'shell.pal.jump'], ['create', 'shell.pal.create'], ['search', 'shell.pal.search'], ['ask', 'shell.pal.ask']]
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); if (tab === 'ask' && query) setQuery(''); else closePalette(); return }
    if (e.key === 'Tab') { e.preventDefault(); const i = tabs.findIndex(([k]) => k === tab); setTab((tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length] as [Tab, string])[0]); return }
    if (tab === 'ask') return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); items[active]?.run() }
  }
  let lastGroup: Group | null = null
  return (
    <div className={css.scrim} onMouseDown={(e) => { if (e.target === e.currentTarget) closePalette() }}>
      <div className={css.dialog} role="dialog" aria-modal="true" aria-label={t('shell.paletteTitle')} onKeyDown={onKey}>
        <div className={css.inputRow}>
          {tab === 'ask' ? <IconSparkle size={16} /> : <IconSearch size={16} />}
          <input ref={input} className={css.input} value={query} onChange={(e) => { setQuery(e.target.value) }} placeholder={tab === 'ask' ? t('shell.pal.askPlaceholder') : t('shell.pal.placeholder')} role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={tab !== 'ask' && items[active] ? 'pal-' + items[active].id : undefined} aria-autocomplete="list" />
          <button type="button" className={css.close} onClick={closePalette} aria-label={t('common.close')}><IconClose size={14} /></button>
        </div>
        <div className={css.tabs} role="tablist">
          {tabs.map(([k, key]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={cx(css.tab, tab === k && css.tabOn)} onClick={() => { setTab(k); input.current?.focus() }}>{t(key)}</button>)}
        </div>
        {tab === 'ask' ? (askMode ? (() => { const Ask = askMode; return <Ask query={query} setQuery={setQuery} close={closePalette} /> })() : <AskPane q={query} />) : (
          <div className={css.body}>
          <div className={css.list} id="pal-list" role="listbox" ref={list}>
            {items.length === 0 && <p className={css.empty}>{query ? t('shell.pal.empty', { q: query }) : t('shell.pal.placeholder')}</p>}
            {items.map((it, i) => {
              const head = it.group !== lastGroup
              lastGroup = it.group
              const Icon = it.icon
              return (
                <div key={it.id}>
                  {head && <div className={css.group} role="presentation">{t(GROUP_KEY[it.group])}</div>}
                  <div id={'pal-' + it.id} role="option" aria-selected={i === active} data-active={i === active} className={cx(css.row, i === active && css.rowOn)} onMouseMove={() => { if (active !== i) setActive(i) }} onClick={it.run}>
                    {it.person ? <Avatar kind={it.person.kind} name={it.person.name} size={28} /> : <span className={css.rowIcon} data-hue={GROUP_HUE[it.group]}><Icon size={16} /></span>}
                    <span className={css.rowTitle}>{it.title}</span>
                    {it.sub && <span className={css.rowSub}>{it.sub}</span>}
                  </div>
                </div>
              )
            })}
          </div>
          <PreviewPane pv={items[active]?.preview} />
          </div>
        )}
        <div className={css.foot}><span><kbd>↑↓</kbd> {t('shell.pal.hintNav')}</span><span><kbd>↵</kbd> {t('shell.pal.hintOpen')}</span><span><kbd>Tab</kbd> {t('shell.pal.hintAsk')}</span><span><kbd>Esc</kbd> {t('shell.pal.hintClose')}</span></div>
      </div>
    </div>
  )
}
