/**
 * Right sidebar (H4): Files tree, document preview (markdown, code, image, PDF), terminal, browser, plan and diff
 * review tabs. Docked track or fullscreen. Lands in `ui-sidebar-right` over `ui-dockkit`; tab bodies in
 * `ui-sidebar-files`, `-terminal`, `-browser`, `-documentpreview`, `ui-plan` and `ui-deliverables`.
 */
import { useRef, useState, type CSSProperties } from 'react'
import { MarkdownText } from '@prim/markdown/MarkdownText.tsx'
import { Button, EmptyState, IconChevronDown, IconChevronRight, IconClose, IconGlobe, IconRefresh, IconList, Notice, Tooltip } from '../../ds/index.ts'
import { IconBack, IconDiff, IconFile, IconFolder, IconForward, IconMaximize, IconMinimize, IconTerminal, IconZoomIn, IconZoomOut } from '../ui-conversation/icons.tsx'
import { Tile, hueOfFile } from '../ui-conversation/Tile.tsx'
import { ReviewTab } from '../ui-deliverables/ReviewTab.tsx'
import { PlanCard } from '../ui-user-questions/PlanReviewPanel.tsx'
import { useMarkdownLabels } from '../ui-tool/labels.ts'
import { useLang, useT } from '../../i18n/index.ts'
import { FILE_BODY, FS_TREE, type ChangedFile, type Item } from '../../store/domains/conversation.ts'
import css from './right.module.css'

export type SideTab = 'files' | 'preview' | 'terminal' | 'browser' | 'plan' | 'review'
export const SIDE_TABS: SideTab[] = ['files', 'preview', 'terminal', 'browser', 'plan', 'review']

export function FilesBody({ changed, current, onOpen }: { changed: Set<string>; current: string | undefined; onOpen: (p: string) => void }) {
  const lang = useLang()
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const rows = FS_TREE.filter((n) => {
    if (q) return n.kind === 'file' && n.path.toLowerCase().includes(q)
    const parts = n.path.split('/')
    return parts.slice(0, -1).every((_, i) => !closed.has(parts.slice(0, i + 1).join('/')))
  })
  return (
    <div className={css.filesWrap}>
      <div className={css.fileSearch}>
        <input
          type="search"
          value={query}
          placeholder={lang === 'zh' ? '筛选文件夹与文件…' : 'Filter folders & files…'}
          aria-label={lang === 'zh' ? '筛选文件' : 'Filter files'}
          onChange={(e) => { setQuery(e.target.value) }}
        />
      </div>
      <div className={css.tree} role="tree">
        {rows.map((n) => {
          const depth = q ? 0 : n.path.split('/').length - 1
          const name = q ? n.path : n.path.split('/').pop()
          return (
            <button key={n.path} type="button" role="treeitem" className={css.node} aria-current={current === n.path} aria-expanded={n.kind === 'dir' ? !closed.has(n.path) : undefined} data-depth={depth} onClick={() => { if (n.kind === 'dir') setClosed((c) => { const x = new Set(c); if (x.has(n.path)) x.delete(n.path); else x.add(n.path); return x }); else onOpen(n.path) }}>
              <span className={css.indent} style={{ '--depth': depth } as CSSProperties} aria-hidden="true" />
              {n.kind === 'dir' ? (closed.has(n.path) ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />) : <span className={css.glyphGap} />}
              {n.kind === 'dir' ? <IconFolder size={14} /> : <Tile hue={hueOfFile(n.path)} size={18}><IconFile size={11} /></Tile>}
              <span className={css.nodeName}>{name}</span>
              {n.size && <span className={css.nodeSize}>{n.size}</span>}
              {changed.has(n.path) && <i className={css.changed} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function PreviewBody({ path }: { path: string | undefined }) {
  const t = useT(); const uiLang = useLang(); const labels = useMarkdownLabels()
  const zh = uiLang === 'zh'
  const [zoom, setZoom] = useState(100)
  const [page, setPage] = useState(1)
  const [rawMode, setRawMode] = useState(false)
  if (!path) return <EmptyState compact illustration="docs" title={t('conv.preview.empty')} body={t('conv.preview.emptyBody')} />
  const node = FS_TREE.find((n) => n.path === path)
  const lang = node?.lang ?? 'text'
  const body = FILE_BODY[path] ?? ''
  const zoomable = lang === 'md' || lang === 'image' || lang === 'pdf' || lang === 'office'
  const canToggleRaw = lang === 'md' || lang === 'html'
  const csvRows = (lang === 'excel' || lang === 'csv') ? body.trim().split('\n').map((r) => r.split(',')) : []
  const officeBlocks = lang === 'office' ? body.trim().split('\n\n') : []
  return (
    <>
      <div className={css.previewBar}>
        <span className={css.p} title={path}>{path}</span>
        <span className={css.typeTag}>{lang.toUpperCase()}</span>
        {canToggleRaw && (
          <Button size="sm" variant="ghost" onClick={() => { setRawMode((v) => !v) }}>
            {rawMode ? (zh ? '预览' : 'Preview') : (zh ? '源码' : 'Source')}
          </Button>
        )}
        {zoomable && !rawMode && <><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.preview.zoomOut')} icon={<IconZoomOut size={14} />} onClick={() => { setZoom((z) => Math.max(60, z - 20)) }} /><span className={css.zoomVal}>{zoom}%</span><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.preview.zoomIn')} icon={<IconZoomIn size={14} />} onClick={() => { setZoom((z) => Math.min(200, z + 20)) }} /></>}
      </div>
      <div className={css.body}>
        {lang === 'md' && !rawMode && <div className={css.doc} data-zoom={zoom} ref={(el) => { if (el) el.style.zoom = String(zoom / 100) }}><MarkdownText text={body || '# ' + path} labels={labels} /></div>}
        {(lang === 'ts' || lang === 'json' || lang === 'yaml' || lang === 'text' || ((lang === 'md' || lang === 'html') && rawMode)) && (
          <pre className={css.code}><code>{(body || '').split('\n').map((l, i) => (
            <span key={i} className={css.ln} data-warn={/\bWARN\b/.test(l) || undefined} data-ok={/\bOK\b/.test(l) || undefined}>
              <span>{i + 1}</span><span>{l}</span>
            </span>
          ))}</code></pre>
        )}
        {(lang === 'excel' || lang === 'csv') && (
          <div className={css.sheetWrap}>
            <table className={css.sheetTable}>
              <thead>
                <tr>
                  <th className={css.sheetIdx}>#</th>
                  {(csvRows[0] ?? []).map((h, i) => <th key={i}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {csvRows.slice(1).map((row, ri) => (
                  <tr key={ri}>
                    <td className={css.sheetIdx}>{ri + 1}</td>
                    {row.map((cell, ci) => <td key={ci} data-num={/^[+-]?[$]?\d/.test(cell.trim()) || undefined}>{cell}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {lang === 'office' && (
          <article className={css.officeDoc} ref={(el) => { if (el) el.style.zoom = String(zoom / 100) }}>
            {officeBlocks.map((blk, i) => i === 0
              ? <h2 key={i} className={css.officeTitle}>{blk}</h2>
              : <p key={i} className={css.officePara}>{blk}</p>)}
          </article>
        )}
        {lang === 'html' && !rawMode && (
          <div className={css.htmlFrame}>
            <iframe title={path} sandbox="" srcDoc={body} className={css.htmlIframe} />
          </div>
        )}
        {lang === 'image' && <div className={css.imgBox} ref={(el) => { if (el) el.style.zoom = String(zoom / 100) }}><svg viewBox="0 0 320 200" width="320" role="img" aria-label={path}><rect width="320" height="200" rx="8" fill="var(--dsx-sunken)" /><rect x="24" y="28" width="96" height="56" rx="6" fill="none" stroke="var(--dsx-agent-ring)" strokeWidth="2" /><rect x="200" y="28" width="96" height="56" rx="6" fill="none" stroke="var(--dsx-info-dot)" strokeWidth="2" /><rect x="112" y="124" width="96" height="48" rx="6" fill="none" stroke="var(--dsx-success-dot)" strokeWidth="2" /><path d="M120 56h80M160 84v40" stroke="var(--dsx-text-3)" strokeWidth="2" /></svg></div>}
        {lang === 'pdf' && <><div className={css.pdfPage} ref={(el) => { if (el) el.style.zoom = String(zoom / 100) }}><h4>Handbook · {page}</h4>{Array.from({ length: 14 }, (_, i) => <i key={i} />)}</div>
          <div className={css.previewBar}><Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => { setPage(page - 1) }}>{t('conv.preview.prev')}</Button><span className={css.zoomVal}>{page} / 4</span><Button size="sm" variant="ghost" disabled={page >= 4} onClick={() => { setPage(page + 1) }}>{t('conv.preview.next')}</Button></div></>}
      </div>
    </>
  )
}

interface TermLine { id: number; kind: 'cmd' | 'out' | 'err'; text: string }
function TerminalBody() {
  const t = useT()
  const [lines, setLines] = useState<TermLine[]>([{ id: 0, kind: 'out', text: t('conv.term.welcome') }])
  const [v, setV] = useState('')
  const n = useRef(1)
  const out = useRef<HTMLDivElement>(null)
  const run = (cmd: string): void => {
    const c = cmd.trim(); if (!c) return
    const add: TermLine[] = [{ id: n.current++, kind: 'cmd', text: c }]
    const [bin = '', ...args] = c.split(/\s+/)
    if (bin === 'ls') add.push({ id: n.current++, kind: 'out', text: 'README.md  docs  package.json  src  tests' })
    else if (bin === 'pwd') add.push({ id: n.current++, kind: 'out', text: '/Users/you/code/atlas' })
    else if (bin === 'echo') add.push({ id: n.current++, kind: 'out', text: args.join(' ') })
    else if (bin === 'pnpm' || bin === 'npm') add.push({ id: n.current++, kind: 'out', text: ' ✓ tests/export.test.ts (20)\n Tests  20 passed (20)' })
    else if (bin === 'help') add.push({ id: n.current++, kind: 'out', text: t('conv.term.help') })
    else add.push({ id: n.current++, kind: 'err', text: t('conv.term.notFound', { cmd: bin }) })
    setLines((l) => [...l, ...add]); setV('')
    setTimeout(() => { out.current?.scrollTo({ top: out.current.scrollHeight }) }, 0)
  }
  return (
    <div className={css.term}>
      <div className={css.termOut} ref={out} role="log">{lines.map((l) => <div key={l.id} className={l.kind === 'cmd' ? css.cmd : l.kind === 'err' ? css.err : undefined}>{l.kind === 'cmd' && <b>$ </b>}{l.text}</div>)}</div>
      <div className={css.termIn}><b>$</b><input aria-label={t('conv.tab.terminal')} value={v} spellCheck={false} onChange={(e) => { setV(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) run(v) }} /></div>
    </div>
  )
}

function BrowserBody() {
  const t = useT()
  const [url, setUrl] = useState('https://docs.moonloom.dev/atlas/export')
  const [draft, setDraft] = useState(url)
  const [hist, setHist] = useState<string[]>([url]); const [i, setI] = useState(0)
  const ok = /^(https?:\/\/)/i.test(url)
  const go = (u: string): void => { const next = hist.slice(0, i + 1).concat(u); setHist(next); setI(next.length - 1); setUrl(u); setDraft(u) }
  return (
    <>
      <div className={css.browserBar}>
        <Button iconOnly size="sm" variant="ghost" aria-label={t('conv.browser.back')} icon={<IconBack size={14} />} disabled={i === 0} onClick={() => { setI(i - 1); setUrl(hist[i - 1] as string); setDraft(hist[i - 1] as string) }} />
        <Button iconOnly size="sm" variant="ghost" aria-label={t('conv.browser.forward')} icon={<IconForward size={14} />} disabled={i >= hist.length - 1} onClick={() => { setI(i + 1); setUrl(hist[i + 1] as string); setDraft(hist[i + 1] as string) }} />
        <Button iconOnly size="sm" variant="ghost" aria-label={t('conv.browser.reload')} icon={<IconRefresh size={14} />} onClick={() => { setUrl(url) }} />
        <input className={css.url} aria-label={t('conv.browser.url')} value={draft} onChange={(e) => { setDraft(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) go(draft.trim()) }} />
      </div>
      <div className={css.page}>
        {ok ? <><h2>Export ordering</h2><p>{t('conv.browser.page')}</p><Notice tone="info">{t('conv.browser.sandbox')}</Notice></> : <Notice tone="warn" title={t('conv.browser.blocked')}>{t('conv.browser.blockedBody')}</Notice>}
      </div>
    </>
  )
}

export interface RightSidebarProps {
  tab: SideTab; onTab: (t: SideTab) => void
  items: Item[]; files: ChangedFile[]; deliverablesId: string | undefined
  previewPath: string | undefined; onPreview: (p: string) => void
  reviewPath: string | undefined
  onMark: (itemId: string, path: string, v: boolean) => void
  fullscreen: boolean; onFullscreen: () => void; onClose: () => void
}

export function RightSidebar(p: RightSidebarProps) {
  const t = useT()
  const plan = [...p.items].reverse().find((i): i is Extract<Item, { kind: 'plan' }> => i.kind === 'plan')
  const changed = new Set(p.files.map((f) => f.path))
  const unreviewed = p.files.filter((f) => !f.reviewed).length
  const icon = { files: <IconFolder size={14} />, preview: <IconFile size={14} />, terminal: <IconTerminal size={14} />, browser: <IconGlobe size={14} />, plan: <IconList size={14} />, review: <IconDiff size={14} /> }
  return (
    <aside className={css.root} data-full={p.fullscreen ? '' : undefined} aria-label={t('conv.side.title')}>
      <div className={css.tabs} role="tablist" aria-label={t('conv.side.title')}>
        {SIDE_TABS.map((x) => (
          <button key={x} type="button" role="tab" id={'side-' + x} aria-selected={p.tab === x} aria-controls="side-panel" className={css.tab} onClick={() => { p.onTab(x) }}>{icon[x]}<span className={css.lbl}>{t('conv.tab.' + x)}</span>{x === 'review' && unreviewed > 0 && <span className={css.tabBadge}>{unreviewed}</span>}</button>
        ))}
        <span className={css.spacer} />
        <Tooltip label={p.fullscreen ? t('conv.side.dock') : t('conv.side.fullscreen')}><Button iconOnly size="sm" variant="ghost" aria-label={p.fullscreen ? t('conv.side.dock') : t('conv.side.fullscreen')} icon={p.fullscreen ? <IconMinimize size={14} /> : <IconMaximize size={14} />} onClick={p.onFullscreen} /></Tooltip>
        <Tooltip label={t('conv.side.close')}><Button iconOnly size="sm" variant="ghost" aria-label={t('conv.side.close')} icon={<IconClose size={14} />} onClick={p.onClose} /></Tooltip>
      </div>
      <div className={css.body} id="side-panel" role="tabpanel" aria-labelledby={'side-' + p.tab}>
        {p.tab === 'files' && <FilesBody changed={changed} current={p.previewPath} onOpen={p.onPreview} />}
        {p.tab === 'preview' && <PreviewBody path={p.previewPath} />}
        {p.tab === 'terminal' && <TerminalBody />}
        {p.tab === 'browser' && <BrowserBody />}
        {p.tab === 'plan' && (plan ? <div className={css.planList}><PlanCard plan={plan.plan} /></div> : <EmptyState compact illustration="tasks" title={t('conv.plan.empty')} body={t('conv.plan.emptyBody')} />)}
        {p.tab === 'review' && <ReviewTab key={p.reviewPath ?? ''} files={p.files} initial={p.reviewPath} onMark={(path, v) => { if (p.deliverablesId) p.onMark(p.deliverablesId, path, v) }} onAcceptAll={() => { for (const f of p.files) if (p.deliverablesId) p.onMark(p.deliverablesId, f.path, true) }} />}
      </div>
    </aside>
  )
}
