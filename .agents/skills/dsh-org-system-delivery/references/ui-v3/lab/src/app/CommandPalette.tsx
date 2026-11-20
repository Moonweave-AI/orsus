/** Command palette (P6): jump to any screen, create things, search store entities, Ask mode stub. */
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { IconBot, IconChat, IconCheckCircle, IconClose, IconFlag, IconKanban, IconSearch, IconSidebar, IconSparkle, IconSun, IconUser, IconZap, IconPlus, type IconProps } from '../ds/index.ts'
import { IconFile } from './_pending/icons.tsx'
import { Avatar, cx, toast } from '../ds/index.ts'
import { shared } from '../shared.ts'
import { actions, usePeople, useStore, type Text } from '../store/index.ts'
import { loc, useLang, useT } from '../i18n/index.ts'
import { ALL_NAV } from './nav.ts'
import { closePalette, useChrome } from './chrome.ts'
import { getScreens } from './registry.ts'
import { navigate } from './router.ts'
import { ROUTES } from './routes.ts'
import css from './CommandPalette.module.css'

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
interface Item { id: string; group: Group; icon: ComponentType<IconProps>; title: string; sub?: string; person?: { kind: 'human' | 'agent'; name: string }; run: () => void }
const GROUP_KEY: Record<Group, string> = { screens: 'shell.pal.screens', actions: 'shell.pal.actions', tasks: 'shell.pal.tasks', projects: 'shell.pal.projects', people: 'shell.pal.people', sessions: 'shell.pal.sessions', pages: 'shell.pal.pages' }
const match = (q: string, ...hay: string[]): boolean => hay.some((h) => h.toLowerCase().includes(q))

function useItems(query: string, tab: Tab): Item[] {
  const t = useT()
  const lang = useLang()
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
      for (const n of ALL_NAV) { seen.add(n.route); out.push({ id: 'nav-' + n.id, group: 'screens', icon: n.icon, title: t(n.labelKey), ...(n.shortcut ? { sub: `g ${n.shortcut}` } : {}), run: go(n.route) }) }
      for (const s of getScreens()) {
        if (s.hidden || s.route.includes(':') || seen.has(s.route)) continue
        seen.add(s.route)
        out.push({ id: 'scr-' + s.id, group: 'screens', icon: IconFile, title: t(s.title), sub: s.route, run: go(s.route) })
      }
    }
    if (tab === 'all' || tab === 'create') {
      const act = (id: string, icon: ComponentType<IconProps>, title: string, run: () => void): void => { out.push({ id, group: 'actions', icon, title, run: () => { closePalette(); run() } }) }
      act('new-task', IconPlus, t('shell.pal.newTask'), () => { navigate(ROUTES.work + '/new?into=p-inbox') })
      if (captureFn && query.trim()) { const cap = captureFn; const title = query.trim(); act('capture', IconPlus, t('personal.palCapture', { q: title }), () => { void cap(title).then((r) => { toast({ title: t('personal.palCaptured', { key: r.key }), tone: 'success' }) }) }) }
      act('new-project', IconKanban, t('shell.pal.newProject'), () => { navigate(ROUTES.work + '/project/new') })
      act('new-auto', IconZap, t('shell.pal.newAutomation'), () => { navigate(ROUTES.automations + '/new') })
      act('new-session', IconChat, t('shell.pal.newSession'), () => { navigate(ROUTES.newSession) })
      act('toggle-sb', IconSidebar, t('shell.pal.toggleSidebar'), () => { shared.prefs.set({ sidebarCollapsed: !shared.prefs.state.sidebarCollapsed }) })
      act('toggle-theme', IconSun, t('shell.pal.toggleTheme'), () => { const dark = document.documentElement.dataset.theme === 'dark'; shared.prefs.set({ theme: dark ? 'light' : 'dark' }) })
    }
    if (tab === 'all' || tab === 'search') {
      if (q) {
        for (const x of tasks) if (match(q, l(x.title), x.key)) out.push({ id: 't-' + x.id, group: 'tasks', icon: IconCheckCircle, title: l(x.title), sub: x.key, run: go(`/work/task/${x.id}`) })
        for (const x of projects) if (match(q, l(x.name), x.key)) out.push({ id: 'p-' + x.id, group: 'projects', icon: IconFlag, title: l(x.name), sub: x.key, run: go(`/work?project=${x.id}`) })
        for (const p of people) if (match(q, l(p.name))) out.push({ id: 'u-' + p.id, group: 'people', icon: p.kind === 'agent' ? IconBot : IconUser, title: l(p.name), person: { kind: p.kind, name: l(p.name) }, sub: p.kind === 'agent' ? t('common.agent') : l(p.title), run: go(`${ROUTES.members}?person=${p.id}`) })
        for (const x of sessions) if (match(q, l(x.title))) out.push({ id: 's-' + x.id, group: 'sessions', icon: IconChat, title: l(x.title), run: go(ROUTES.session(x.id)) })
        for (const x of pages) if (match(q, l(x.title))) out.push({ id: 'g-' + x.id, group: 'pages', icon: IconFile, title: l(x.title), run: go(`/space/page/${x.id}`) })
      }
    }
    const filtered = q ? out.filter((i) => ['tasks', 'projects', 'people', 'sessions', 'pages'].includes(i.group) || match(q, i.title, i.sub ?? '')) : out
    const cap: Partial<Record<Group, number>> = q ? { tasks: 6, projects: 4, people: 5, sessions: 4, pages: 4 } : {}
    const counts: Partial<Record<Group, number>> = {}
    return filtered.filter((i) => { counts[i.group] = (counts[i.group] ?? 0) + 1; return (counts[i.group] as number) <= (cap[i.group] ?? 99) })
  }, [query, tab, lang, people, tasks, projects, sessions, pages, t])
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
                    {it.person ? <Avatar kind={it.person.kind} name={it.person.name} size={20} /> : <span className={css.rowIcon}><Icon size={16} /></span>}
                    <span className={css.rowTitle}>{it.title}</span>
                    {it.sub && <span className={css.rowSub}>{it.sub}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <div className={css.foot}><span><kbd>↑↓</kbd> {t('shell.pal.hintNav')}</span><span><kbd>↵</kbd> {t('shell.pal.hintOpen')}</span><span><kbd>Tab</kbd> {t('shell.pal.hintAsk')}</span><span><kbd>Esc</kbd> {t('shell.pal.hintClose')}</span></div>
      </div>
    </div>
  )
}
