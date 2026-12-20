/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { Button, IconButton, I, ErrorState, ContextMenu, Picker, AgentAvatar, type MenuEntry, type Opt } from './kit.ts'

import { useT, type Translate } from './runtime.tsx'
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronRight, Columns2, Eye, X } from 'lucide-react'
import { MAX_EDIT, kids, pathOf, type FNode } from './data.ts'
import { AgentReviewBar, TooLarge } from './Extra.tsx'
import { CodeEditor, EditorSkeleton, ImageView, LivePreview } from './Editor.tsx'
import { FolderView } from './FolderView.tsx'
import { FIcon, isRich } from './parts.tsx'
import { MAX_GROUPS, discardDraft, isDirty, keepMine, reloadFromDisk, setDraft, textOf, type FsState, type Group, type Tab, type WB } from './store.ts'

export type Phase = 'ok' | 'loading' | 'error'
/** Workbench actions the page gives to every editor group. */
export interface Bench {
  wb: WB
  s: FsState
  phase: Phase
  leaving: Set<string>
  focus(gid: string): void
  activate(gid: string, key: string): void
  close(gid: string, keys: string[]): void
  commit(gid: string, key: string): void
  pin(gid: string, key: string): void
  openFile(id: string, pin?: boolean, gid?: string): void
  openDir(ref: string, gid?: string): void
  replaceDir(gid: string, key: string, ref: string): void
  split(gid: string, key: string): void
  previewSide(gid: string, id: string): void
  reveal(id: string): void
  copyPath(id: string): void
  drop(gid: string, zone: 'here' | 'split', data: { tab?: { g: string; key: string }; file?: string }): void
  reorder?(gid: string, fromKey: string, toKey: string): void
  jump?: { file: string; line: number; seq: number } | null
  setCursor(file: string, c: { ln: number; col: number }): void
  compare(id: string): void
  review(id: string): void
  upload(dir: string | null): void
  stopAgent: () => void
  retry: () => void
}

const labelOf = (s: FsState, tab: Tab, t: Translate) => {
  const f = s.fs.find(x => x.id === tab.ref)
  return tab.kind === 'dir' ? (f?.name ?? t('files')) : tab.kind === 'pv' ? t('preview2') + (f?.name ?? '') : (f?.name ?? '')
}

function TabStrip({ g, b, focused }: { g: Group; b: Bench; focused: boolean }) {
  const t = useT(); const { s } = b; const ref = useRef<HTMLDivElement>(null); const seen = useRef(new Set(g.tabs.map(x => x.key)))
  useEffect(() => { ref.current?.querySelector(`[data-key="${CSS.escape(g.active ?? '')}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) }, [g.active, g.tabs.length])
  useEffect(() => { g.tabs.forEach(x => seen.current.add(x.key)) })
  const lefts = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const c = ref.current!; const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches; const next = new Map<string, number>()
    c.querySelectorAll<HTMLElement>('[data-key]').forEach((el) => { const k = el.dataset.key!; next.set(k, el.offsetLeft); const was = lefts.current.get(k); if (was != null && !reduce && Math.abs(was - el.offsetLeft) > 1) el.animate([{ transform: `translateX(${was - el.offsetLeft}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' }) })
    lefts.current = next
  }, [g.tabs.map(x => x.key).join()])
  const activeTab = g.tabs.find(x => x.key === g.active); const activeFile = activeTab?.kind === 'file' ? s.fs.find(f => f.id === activeTab.ref) : undefined
  const last = b.wb.groups[b.wb.groups.length - 1]?.id === g.id; const canSplit = b.wb.groups.length < MAX_GROUPS || !last
  const menu = (el: HTMLElement): MenuEntry[] => {
    const key = el.closest('[data-key]')?.getAttribute('data-key'); const i = g.tabs.findIndex(x => x.key === key); const tab = g.tabs[i]
    if (!tab) return []
    return [
      { id: 'close', label: t('close'), shortcut: '⌘W', onSelect: () => b.close(g.id, [tab.key]) },
      { id: 'others', label: t('closeOthers'), disabled: g.tabs.length < 2, onSelect: () => b.close(g.id, g.tabs.filter(x => x.key !== tab.key).map(x => x.key)) },
      { id: 'right', label: t('closeToTheRight'), disabled: i === g.tabs.length - 1, onSelect: () => b.close(g.id, g.tabs.slice(i + 1).map(x => x.key)) },
      { id: 'saved', label: t('closeSaved'), onSelect: () => b.close(g.id, g.tabs.filter(x => x.kind !== 'file' || !isDirty(s, x.ref)).map(x => x.key)) },
      { id: 'all', label: t('closeAll'), onSelect: () => b.close(g.id, g.tabs.map(x => x.key)) },
      { type: 'sep' },
      { id: 'keepOpen', label: t('keepOpen'), disabled: !tab.tmp, onSelect: () => b.pin(g.id, tab.key) },
      { id: 'split', label: t('splitRight'), shortcut: '⌘\\', disabled: !canSplit, onSelect: () => b.split(g.id, tab.key) },
      { type: 'sep' },
      { id: 'reveal', label: t('revealInSidebar'), onSelect: () => b.reveal(tab.ref) },
      { id: 'copy', label: t('copyPath'), onSelect: () => b.copyPath(tab.ref) },
    ]
  }
  return (
    <div className={k('fl-strip')} data-focus={focused || undefined}>
      <ContextMenu items={menu} width={220}>
        <div className={k('fl-tabs')} ref={ref} role="tablist" aria-label={t('openFiles')} onWheel={(e) => { if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY }}>
          {g.tabs.map((tab) => {
            const f = s.fs.find(x => x.id === tab.ref); const dirty = tab.kind === 'file' && isDirty(s, tab.ref); const agent = tab.kind === 'file' && s.agent?.file === tab.ref ? s.agent : null
            const lk = `${g.id}:${tab.key}`; const name = labelOf(s, tab, t)
            return (
              <div key={tab.key} role="tab" tabIndex={g.active === tab.key ? 0 : -1} aria-selected={g.active === tab.key} data-key={tab.key} data-tmp={tab.tmp || undefined} data-dirty={dirty || undefined} data-new={!seen.current.has(tab.key) || undefined} data-leaving={b.leaving.has(lk) || undefined}
                className={k('fl-tab')} draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-fl-tab', JSON.stringify({ g: g.id, key: tab.key })); e.dataTransfer.effectAllowed = 'move' }}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-fl-tab')) { e.preventDefault(); e.stopPropagation(); e.currentTarget.dataset.over = 'true' } }}
                onDragLeave={(e) => { delete e.currentTarget.dataset.over }}
                onDrop={(e) => { delete e.currentTarget.dataset.over; const raw = e.dataTransfer.getData('application/x-fl-tab'); if (!raw) return; e.preventDefault(); e.stopPropagation(); const src = JSON.parse(raw) as { g: string; key: string }; if (src.g === g.id) b.reorder?.(g.id, src.key, tab.key); else b.drop(g.id, 'here', { tab: src }) }}
                onClick={() => b.activate(g.id, tab.key)} onDoubleClick={() => b.pin(g.id, tab.key)} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); b.close(g.id, [tab.key]) } }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.activate(g.id, tab.key) } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const nx = g.tabs[g.tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1)]; if (nx) { e.preventDefault(); b.activate(g.id, nx.key); requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(nx.key)}"]`)?.focus()) } } }}
                onAnimationEnd={(e) => { if (b.leaving.has(lk) && e.target === e.currentTarget) b.commit(g.id, tab.key) }}>
                {agent ? <span className={k('fl-tab-ag')} title={t('isEditing', { name: agent.name })}><AgentAvatar agentId={agent.id} name={agent.name} size={16} live presence={false} /></span> : <FIcon file={f} pv={tab.kind === 'pv'} />}
                <span className={k('trunc fl-tab-n')}>{name}</span>
                <button type="button" className={k('fl-x')} tabIndex={-1} aria-label={(dirty ? t('unsavedClose') : t('close2')) + name} onClick={(e) => { e.stopPropagation(); b.close(g.id, [tab.key]) }}>
                  {dirty && <span className={k('fl-dot')} role="img" aria-label={t('unsaved')} />}<span className={k('fl-x-ic')}><I icon={X} size={14} /></span>
                </button>
              </div>
            )
          })}
        </div>
      </ContextMenu>
      <div className={k('fl-strip-act')}>
        {activeFile && isRich(activeFile) && <IconButton size="xs" icon={Eye} label={t('openPreviewToTheSide')} kbd="⌘⌥P" onClick={() => b.previewSide(g.id, activeFile.id)} />}
        <IconButton size="xs" icon={Columns2} label={t('splitRight')} kbd="⌘\" disabled={!activeTab || !canSplit} onClick={() => activeTab && b.split(g.id, activeTab.key)} />
      </div>
    </div>
  )
}

function Crumbs({ g, tab, b }: { g: Group; tab: Tab; b: Bench }) {
  const t = useT(); const { s } = b
  const chain = tab.kind === 'dir' ? pathOf(s.fs, tab.ref || null) : pathOf(s.fs, tab.ref)
  const sep = <I icon={ChevronRight} size={12} />
  if (tab.kind === 'dir') {
    return (
      <nav className={k('fl-bc')} aria-label={t('breadcrumb')}>
        <button className={k('fl-bc-b')} data-cur={!tab.ref || undefined} onClick={() => b.replaceDir(g.id, tab.key, '')}>{t('files')}</button>
        {chain.map((c, i) => <span key={c.id} className={k('row')}>{sep}<button className={k('fl-bc-b')} data-cur={i === chain.length - 1 || undefined} onClick={() => b.replaceDir(g.id, tab.key, c.id)}>{c.name}</button></span>)}
      </nav>
    )
  }
  const pick = (id: string) => { const f = s.fs.find(x => x.id === id)!; if (f.kind === 'folder') b.openDir(f.id, g.id); else b.openFile(f.id, false, g.id) }
  if (chain.length === 0) return null
  return (
    <nav className={k('fl-bc')} aria-label={t('breadcrumb')}>
      {chain.map((c, i) => {
        const sibs: Opt[] = kids(s.fs, c.parent).sort((x, y) => (x.kind === 'folder' ? 0 : 1) - (y.kind === 'folder' ? 0 : 1) || x.name.localeCompare(y.name)).map((f: FNode) => ({ id: f.id, label: f.name, art: <FIcon file={f} /> }))
        return (
          <span key={c.id} className={k('row')}>{i > 0 && sep}
            <Picker<string> value={[c.id]} onChange={([id]) => id && pick(id)} options={sibs} searchable={sibs.length > 8} width={220} ariaLabel={c.name}
              trigger={({ ref, onClick, open }) => <button ref={ref} className={k('fl-bc-b')} data-cur={i === chain.length - 1 || undefined} aria-haspopup="listbox" aria-expanded={open} onClick={onClick}>{i === chain.length - 1 && <FIcon file={c} pv={tab.kind === 'pv'} size={13} />}{c.name}</button>} />
          </span>
        )
      })}
    </nav>
  )
}

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) { return <div className={k('fl-note')} data-tone={tone} role="status">{children}</div> }

function Body({ g, tab, b }: { g: Group; tab: Tab; b: Bench }) {
  const t = useT(); const { s } = b; const f = s.fs.find(x => x.id === tab.ref)
  if (tab.kind === 'dir') return <FolderView s={s} dir={tab.ref || null} phase={b.phase} onOpenFile={id => b.openFile(id, true, g.id)} onEnter={id => b.replaceDir(g.id, tab.key, id)} onRetry={b.retry} onUpload={() => b.upload(tab.ref || null)} />
  if (!f) return null
  const text = textOf(s, f.id)
  const waiting = f.kind !== 'image' && f.kind !== 'folder' && f.size <= MAX_EDIT && !s.loaded.has(f.id)
  if (tab.kind === 'pv') return b.phase === 'loading' || waiting ? <EditorSkeleton /> : <LivePreview file={f} text={text} />
  if (b.phase === 'loading' || waiting) return <EditorSkeleton />
  if (b.phase === 'error') return <div className={k('fl-center')}><ErrorState title={t('cannotRead', { name: f.name })} desc={t('theFileServiceDidNot2')} onRetry={b.retry} retryLabel={t('retry')} /></div>
  if (f.kind === 'image') return <ImageView file={f} />
  if (f.size > MAX_EDIT || f.body === undefined) return <TooLarge f={f} />
  const agent = s.agent?.file === f.id ? s.agent : null; const changed = s.disk[f.id] != null; const ro = s.role === 'viewer'; const by = s.diskBy[f.id]
  return (
    <>
      {agent && <Note><AgentAvatar agentId={agent.id} name={agent.name} size={16} live presence={false} /><span className={k('grow trunc')}>{t('isEditing2', { name: agent.name })}<span className={k('c3')}> · {t('allowedByWorkspacePolicyYou')}</span></span><Button size="xs" variant="ghost" onClick={b.stopAgent}>{t('stop')}</Button></Note>}
      {changed && !agent && <Note tone="warning"><span className={k('grow trunc')}>{by ? t('changedOnDiskByYou', { name: by.name }) : t('changedOnDisk')}</span><Button size="xs" variant="ghost" onClick={() => b.compare(f.id)}>{t('compare2')}</Button><Button size="xs" variant="ghost" onClick={() => keepMine(f.id)}>{t('keepMine')}</Button><Button size="xs" variant="ghost" onClick={() => reloadFromDisk(f.id)}>{t('reload')}</Button></Note>}
      {ro && <Note><span className={k('grow trunc')}>{t('youCanViewThisFile')}</span><Button size="xs" variant="ghost" onClick={() => b.copyPath(f.id)}>{t('copyPath')}</Button></Note>}
      {s.offline && !ro && <Note tone="warning"><span className={k('grow trunc')}>{t('offlineChangesStayAsDrafts2')}</span></Note>}
      <AgentReviewBar s={s} file={f.id} onReview={() => b.review(f.id)} />
      <CodeEditor key={f.id} file={f} text={text} readOnly={ro} jumpLine={b.jump && b.jump.file === f.id ? b.jump : undefined} onChange={(v) => { if (tab.tmp) b.pin(g.id, tab.key); if (v === f.body) discardDraft(f.id); else setDraft(f.id, v) }} onCursor={p => b.setCursor(f.id, p)} label={t('edit') + f.name} />
    </>
  )
}

/** One editor group: tab strip, breadcrumb and the active tab's content. Accepts dropped tabs and explorer files (left 3/4 opens here, right edge splits). */
export function EditorGroup({ g, b, focused, isNew }: { g: Group; b: Bench; focused: boolean; isNew: boolean }) {
  const t = useT()
  const [zone, setZone] = useState<'here' | 'split' | null>(null)
  const tab = g.tabs.find(x => x.key === g.active)
  const ours = (e: DragEvent) => e.dataTransfer.types.includes('application/x-fl-tab') || e.dataTransfer.types.includes('application/x-fl-file')
  const zoneOf = (e: DragEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); return e.clientX - r.left > r.width * 0.72 && b.wb.groups.length < MAX_GROUPS ? 'split' : 'here' }
  return (
    <section className={k('fl-group')} data-focus={focused || undefined} data-new={isNew || undefined} aria-label={tab ? labelOf(b.s, tab, t) : undefined} onMouseDownCapture={() => b.focus(g.id)}
      onDragOver={(e) => { if (!ours(e)) return; e.preventDefault(); const z = zoneOf(e); if (z !== zone) setZone(z) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setZone(null) }}
      onDrop={(e) => { if (!ours(e)) return; e.preventDefault(); const z = zoneOf(e); setZone(null); const tg = e.dataTransfer.getData('application/x-fl-tab'); const fl = e.dataTransfer.getData('application/x-fl-file'); b.drop(g.id, z, { ...(tg ? { tab: JSON.parse(tg) as { g: string; key: string } } : {}), ...(fl ? { file: fl } : {}) }) }}>
      <TabStrip g={g} b={b} focused={focused} />
      {tab && <Crumbs g={g} tab={tab} b={b} />}
      <div className={k('fl-gbody')}>{tab && <Body g={g} tab={tab} b={b} />}</div>
      {zone && <div className={k('fl-drop')} data-zone={zone} aria-hidden />}
    </section>
  )
}
