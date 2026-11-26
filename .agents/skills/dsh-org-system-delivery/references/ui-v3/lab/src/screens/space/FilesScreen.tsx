/**
 * Multi-Window File Editor, Preview & Save Workbench (`#/files`):
 * The directory tree expands directly inside the left Sidebar (`FilesSection`); clicking any file opens it here
 * in the right workspace with multi-file tabs, side-by-side Split View (`◫`), Edit / Preview / Live Split modes, and `⌘S` Save.
 */
import { useEffect, useState } from 'react'
import { MarkdownText } from '@prim/markdown/MarkdownText.tsx'
import { Button, Dialog, EmptyState, Field, IconCheck, IconClose, IconPlus, Segmented, Select, TextInput, cx, toast } from '../../ds/index.ts'
import { Tile, hueOfFile } from '../../domain/ui-conversation/Tile.tsx'
import { IconFile } from '../../domain/ui-conversation/icons.tsx'
import { useMarkdownLabels } from '../../domain/ui-tool/labels.ts'
import { useLang } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { filesWorkbench, useFilesWorkbench } from '../../store/domains/filesWorkbench.ts'
import css from './files.module.css'

type PaneMode = 'edit' | 'preview' | 'live'

const BINARY_LANGS = new Set(['image', 'pdf', 'office'])

function FilePane({
  path,
  isSecondary,
  allOpenTabs,
  onSelectPath,
}: {
  path: string
  isSecondary?: boolean | undefined
  allOpenTabs: readonly string[]
  onSelectPath?: ((next: string) => void) | undefined
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const labels = useMarkdownLabels()
  const wb = useFilesWorkbench()
  const node = wb.tree.find((n) => n.path === path)
  const fileLang = node?.lang ?? 'text'
  const isBinary = BINARY_LANGS.has(fileLang)
  const defaultMode: PaneMode = isBinary ? 'preview' : fileLang === 'md' || fileLang === 'html' ? 'live' : 'edit'
  const [mode, setMode] = useState<PaneMode>(defaultMode)

  useEffect(() => {
    setMode(BINARY_LANGS.has(fileLang) ? 'preview' : fileLang === 'md' || fileLang === 'html' ? 'live' : 'edit')
  }, [path, fileLang])

  const savedBody = wb.bodies[path] ?? ''
  const draftBody = wb.drafts[path]
  const currentText = draftBody ?? savedBody
  const dirty = draftBody !== undefined && draftBody !== savedBody
  const lineCount = Math.max(1, currentText.split('\n').length)

  const save = (): void => {
    if (!dirty) return
    filesWorkbench.saveFile(path)
    toast({ title: zh ? `已保存 ${path}` : `Saved ${path}`, tone: 'success' })
  }

  const csvRows = (fileLang === 'csv' || fileLang === 'excel')
    ? currentText.trim().split('\n').map((r) => r.split(','))
    : []

  const renderPreview = () => {
    if (fileLang === 'md') {
      return (
        <div className={css.previewWrap}>
          <div className={css.mdDoc}>
            <MarkdownText text={currentText || `# ${path}`} labels={labels} />
          </div>
        </div>
      )
    }
    if (fileLang === 'csv' || fileLang === 'excel') {
      return (
        <div className={css.previewWrap}>
          <table className={css.csvTable}>
            <thead>
              <tr>{(csvRows[0] ?? []).map((h, i) => <th key={i}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {csvRows.slice(1).map((row, ri) => (
                <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    if (fileLang === 'html') {
      return (
        <div className={css.previewWrap}>
          <iframe title={path} sandbox="" srcDoc={currentText} className={css.htmlFrame} />
        </div>
      )
    }
    if (fileLang === 'image') {
      return (
        <div className={css.previewWrap}>
          <svg viewBox="0 0 360 220" width="360" role="img" aria-label={path}>
            <rect width="360" height="220" rx="10" fill="var(--dsx-surface-subtle)" />
            <rect x="28" y="34" width="110" height="64" rx="8" fill="none" stroke="#8b5cf6" strokeWidth="2.2" />
            <rect x="222" y="34" width="110" height="64" rx="8" fill="none" stroke="#0ea5e9" strokeWidth="2.2" />
            <rect x="125" y="136" width="110" height="54" rx="8" fill="none" stroke="#10b981" strokeWidth="2.2" />
            <path d="M138 66h84M180 98v38" stroke="var(--dsx-text-3)" strokeWidth="2" />
          </svg>
        </div>
      )
    }
    if (fileLang === 'office' || fileLang === 'pdf') {
      return (
        <div className={css.previewWrap}>
          <article className={css.mdDoc}>
            <h3 style={{ marginTop: 0 }}>{path}</h3>
            <pre className={css.codePre}>{currentText}</pre>
          </article>
        </div>
      )
    }
    return (
      <div className={css.previewWrap}>
        <pre className={css.codePre}>{currentText}</pre>
      </div>
    )
  }

  return (
    <section className={css.pane} aria-label={path}>
      <header className={css.paneBar}>
        <div className={css.panePathGroup}>
          <Tile hue={hueOfFile(path)} size={20}><IconFile size={12} /></Tile>
          {isSecondary && onSelectPath && allOpenTabs.length > 1 ? (
            <Select
              value={path}
              onChange={onSelectPath}
              options={allOpenTabs.map((p) => ({ value: p, label: p }))}
            />
          ) : (
            <span className={css.panePath} title={path}>{path}</span>
          )}
          <span className={css.langBadge}>{fileLang.toUpperCase()}</span>
        </div>

        <div className={css.paneTools}>
          {!isBinary && (
            <Segmented
              label={zh ? '视图模式' : 'Mode'}
              value={mode}
              onChange={(v) => { setMode(v as PaneMode) }}
              options={[
                { value: 'edit', label: zh ? '编辑' : 'Edit' },
                { value: 'preview', label: zh ? '预览' : 'Preview' },
                ...(fileLang === 'md' || fileLang === 'html' || fileLang === 'csv' ? [{ value: 'live', label: zh ? '分栏预览' : 'Live split' }] : []),
              ]}
            />
          )}

          {!isBinary && (
            <Button
              size="sm"
              variant={dirty ? 'accent' : 'ghost'}
              icon={<IconCheck size={13} />}
              disabled={!dirty}
              onClick={save}
            >
              {dirty ? (zh ? '保存 (⌘S)' : 'Save (⌘S)') : (zh ? '已保存' : 'Saved')}
            </Button>
          )}

          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const seed = zh ? `请帮我审阅并改进文件 ${path}` : `Review and improve ${path}`
              navigate(`/session/new?seed=${encodeURIComponent(seed)}`)
            }}
          >
            {zh ? '发送到工作会话' : 'Open in Session'}
          </Button>
        </div>
      </header>

      <div className={cx(css.paneBody, mode === 'live' && !isBinary && css.paneBodyLive)}>
        {(mode === 'edit' || mode === 'live') && !isBinary && (
          <div className={css.editorWrap}>
            <div className={css.lineNums} aria-hidden="true">
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <textarea
              className={css.editor}
              value={currentText}
              spellCheck={false}
              aria-label={`${zh ? '编辑文件' : 'Edit'} ${path}`}
              onChange={(e) => { filesWorkbench.setDraft(path, e.target.value) }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault()
                  save()
                } else if (e.key === 'Tab') {
                  e.preventDefault()
                  const el = e.currentTarget
                  const start = el.selectionStart
                  const end = el.selectionEnd
                  const next = currentText.slice(0, start) + '  ' + currentText.slice(end)
                  filesWorkbench.setDraft(path, next)
                  requestAnimationFrame(() => {
                    el.selectionStart = el.selectionEnd = start + 2
                  })
                }
              }}
            />
          </div>
        )}
        {(mode === 'preview' || mode === 'live' || isBinary) && renderPreview()}
      </div>
    </section>
  )
}

export function FilesScreen({ query }: ScreenProps) {
  const lang = useLang()
  const zh = lang === 'zh'
  const wb = useFilesWorkbench()
  const [newFileOpen, setNewFileOpen] = useState(false)
  const [newPath, setNewPath] = useState('')

  const openQueryPath = query.get('open')
  useEffect(() => {
    if (openQueryPath && wb.activeTab !== openQueryPath) {
      filesWorkbench.openFile(openQueryPath)
    }
  }, [openQueryPath, wb.activeTab])

  const createNewFile = (): void => {
    const created = filesWorkbench.createFile(newPath, `# ${newPath.trim()}\n\n`)
    if (created) {
      setNewFileOpen(false)
      setNewPath('')
      navigate(`/files?open=${encodeURIComponent(created)}`, { replace: true })
      toast({ title: zh ? `已创建 ${created}` : `Created ${created}`, tone: 'success' })
    }
  }

  return (
    <div className={css.workbench}>
      <div className={css.tabStrip}>
        <div className={css.tabs} role="tablist" aria-label={zh ? '已打开文件标签' : 'Open file tabs'}>
          {wb.openTabs.map((p) => {
            const active = wb.activeTab === p
            const dirty = wb.drafts[p] !== undefined && wb.drafts[p] !== (wb.bodies[p] ?? '')
            const shortName = p.split('/').pop() ?? p
            return (
              <div
                key={p}
                role="tab"
                tabIndex={0}
                aria-selected={active}
                className={cx(css.tab, active && css.tabActive)}
                title={p}
                onClick={() => {
                  filesWorkbench.openFile(p)
                  navigate(`/files?open=${encodeURIComponent(p)}`, { replace: true })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    filesWorkbench.openFile(p)
                    navigate(`/files?open=${encodeURIComponent(p)}`, { replace: true })
                  }
                }}
              >
                <Tile hue={hueOfFile(p)} size={16}><IconFile size={10} /></Tile>
                <span>{shortName}</span>
                {dirty && <span className={css.dirtyDot} title={zh ? '未保存修改' : 'Unsaved changes'} />}
                {wb.openTabs.length > 1 && (
                  <button
                    type="button"
                    className={css.closeBtn}
                    aria-label={`${zh ? '关闭' : 'Close'} ${shortName}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      filesWorkbench.closeTab(p)
                    }}
                  >
                    <IconClose size={11} />
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <div className={css.stripActions}>
          <Button size="sm" variant="ghost" icon={<IconPlus size={13} />} onClick={() => { setNewFileOpen(true) }}>
            {zh ? '新建文件' : 'New file'}
          </Button>
          <Button
            size="sm"
            variant={wb.splitTab !== null ? 'secondary' : 'ghost'}
            onClick={() => { filesWorkbench.toggleSplit() }}
          >
            {wb.splitTab !== null ? (zh ? '关闭分屏' : 'Single pane') : (zh ? '◫ 双窗口并排' : '◫ Split view')}
          </Button>
        </div>
      </div>

      {wb.openTabs.length === 0 ? (
        <EmptyState illustration="docs" title={zh ? '从左侧目录树选择文件' : 'Pick a file from the sidebar tree'} />
      ) : (
        <div className={cx(css.panes, wb.splitTab !== null && css.panesSplit)}>
          <FilePane path={wb.activeTab} allOpenTabs={wb.openTabs} />
          {wb.splitTab !== null && (
            <FilePane
              path={wb.splitTab}
              isSecondary
              allOpenTabs={wb.openTabs}
              onSelectPath={(next) => { filesWorkbench.toggleSplit(next) }}
            />
          )}
        </div>
      )}

      <Dialog
        open={newFileOpen}
        onClose={() => { setNewFileOpen(false) }}
        title={zh ? '新建文件' : 'New file'}
        footer={
          <>
            <Button variant="ghost" onClick={() => { setNewFileOpen(false) }}>{zh ? '取消' : 'Cancel'}</Button>
            <Button variant="accent" disabled={!newPath.trim()} onClick={createNewFile}>{zh ? '创建并打开' : 'Create & open'}</Button>
          </>
        }
      >
        <Field label={zh ? '文件路径（支持子目录）' : 'File path'} required>
          <TextInput
            autoFocus
            value={newPath}
            placeholder="docs/design-notes.md"
            onChange={(e) => { setNewPath(e.target.value) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && newPath.trim()) createNewFile() }}
          />
        </Field>
      </Dialog>
    </div>
  )
}
