/**
 * Universal multi-format SidePeek file previewer (`shell.peek` kind `'file'`).
 * Previews Markdown (rich + Raw toggle), syntax-highlighted Code & Config with line numbers and Copy,
 * CSV/TSV interactive data tables, PDF & Office (.docx/.xlsx/.pptx), and real binary Images/Audio/Video.
 * @module @moonweaveai/orsus-experimental-client-ui-files/client/FilePeek
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Check, Copy, Download, ExternalLink, FileSpreadsheet, Minus, Plus, Presentation,
} from 'lucide-react'
import {
  FileTypeIcon, MarkdownText,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PeekOwnerProps } from '@moonweaveai/orsus-client-ui-layout/client'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { Button, EmptyState, IconButton } from './kit.ts'
import { k } from './cx.ts'
import { binaryViewer, fmtSize, pathStr, type FNode } from './data.ts'
import { EditorSkeleton, ImageView } from './Editor.tsx'
import { copyText, downloadBlob, highlight, mimeOf } from './parts.tsx'
import { FilesProvider, runtime, type FileBinaryPayload, type FileOfficePreview, type Translate } from './runtime.tsx'
import { cachedBodyOf, ensureBody, subscribeFs } from './store.ts'

/** Preview presentation family selected for a file in {@link FilePeek}. */
export type FilePreviewKind =
  | 'markdown'
  | 'html'
  | 'csv'
  | 'code'
  | 'pdf'
  | 'office'
  | 'image'
  | 'audio'
  | 'video'
  | 'binary'

/** Props injected into {@link FilePeek} through the `shell.peek` slot. */
export interface FilePeekProps extends PeekOwnerProps {
  readonly ws: WorkspaceStore
  readonly t: Translate
  readonly openInFiles: (id: string) => void
}

const MD_EXT_RE = /\.(?:md|mdx|markdown)$/iu
const HTML_EXT_RE = /\.html?$/iu
const CSV_EXT_RE = /\.(?:csv|tsv)$/iu
const TEXT_EXT_SET = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'json', 'yml', 'yaml', 'sql',
  'sh', 'bash', 'zsh', 'css', 'scss', 'less', 'xml', 'toml', 'ini', 'env', 'go', 'rs',
  'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'h', 'hpp', 'rb', 'php', 'lua', 'txt', 'log',
  'conf', 'cfg', 'graphql', 'prisma', 'dockerfile', 'makefile',
])
const MAX_TABLE_ROWS = 200

/**
 * Determine which previewer family renders a given filename and entity kind.
 * @param name - filename with extension.
 * @param kind - optional workspace file kind.
 * @returns previewer family identifier.
 */
export function classifyFilePreview(name: string, kind?: FNode['kind']): FilePreviewKind {
  const lower = name.toLowerCase()
  if (MD_EXT_RE.test(lower) || kind === 'md') return 'markdown'
  if (CSV_EXT_RE.test(lower) || kind === 'csv') return 'csv'
  if (HTML_EXT_RE.test(lower) || kind === 'html') return 'html'
  const viewer = binaryViewer(name)
  if (viewer) return viewer
  if (kind === 'image') return 'image'
  const dot = lower.lastIndexOf('.')
  const ext = dot > 0 ? lower.slice(dot + 1) : lower
  if (TEXT_EXT_SET.has(ext) || kind === 'text') return 'code'
  return 'binary'
}

/**
 * Parse RFC-4180 CSV or TSV text into a matrix of cell strings.
 * @param text - raw CSV/TSV file text.
 * @param delimiter - column separator (`','` or `'\t'`).
 * @returns parsed rows and whether rows were truncated at the preview limit.
 */
export function parseDelimitedTable(text: string, delimiter: ',' | '\t'): {
  readonly rows: readonly (readonly string[])[]
  readonly truncated: boolean
} {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  const normalized = text.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charAt(i)
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      if (row.some(col => col.trim() !== '')) rows.push(row)
      row = []
      cell = ''
      if (rows.length >= MAX_TABLE_ROWS + 1) {
        return { rows: rows.slice(0, MAX_TABLE_ROWS), truncated: true }
      }
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some(col => col.trim() !== '')) rows.push(row)
  return { rows, truncated: false }
}

function extensionBadgeOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : ''
}

function findFileNode(items: FNode[], id: string): FNode | undefined {
  const direct = items.find(item => item.id === id)
  if (direct !== undefined) return direct
  const clean = id.replace(/^\/+|\/+$/gu, '')
  return items.find(item => pathStr(items, item.id) === clean)
}

/**
 * @param props - syntax type, filename and decoded text.
 * @returns numbered lines with syntax highlighting.
 */
export function CodeBlockPreview({ node, text }: { readonly node: Pick<FNode, 'name' | 'kind'>; readonly text: string }): ReactNode {
  const clean = useMemo(() => text.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n').replaceAll('\r', '\n'), [text])
  const lines = useMemo(() => clean.split('\n'), [clean])
  const digits = String(lines.length).length
  return (
    <div className={k('fl-peek-code')} data-file-peek-code="">
      <div className={k('fl-peek-gutter')} aria-hidden="true" style={{ minWidth: `${Math.max(2, digits) * 8 + 18}px` }}>
        {lines.map((_line, idx) => <span key={idx}>{idx + 1}</span>)}
      </div>
      <pre className={k('fl-peek-pre')}>{highlight(node.kind, clean, node.name)}</pre>
    </div>
  )
}

/**
 * @param props - decoded table, field separator and locale.
 * @returns a bounded table with its header row.
 */
export function CsvTablePreview({ text, delimiter, t }: {
  readonly text: string
  readonly delimiter: ',' | '\t'
  readonly t: Translate
}): ReactNode {
  const parsed = useMemo(() => parseDelimitedTable(text, delimiter), [text, delimiter])
  const header = parsed.rows[0]
  if (header === undefined) {
    return <EmptyState compact illustration="docs" title={t('entity.emptyPreview')} body={t('peek.noTextBody')} />
  }
  const bodyRows = parsed.rows.slice(1)
  const colCount = Math.max(header.length, ...bodyRows.map(r => r.length))
  return (
    <div className={k('fl-peek-table-wrap')} data-file-peek-table="">
      <div className={k('fl-peek-table-meta')}>
        <span>{t('peek.rowsCols', { rows: bodyRows.length, cols: colCount })}</span>
        {parsed.truncated && <span>{t('peek.truncated')}</span>}
      </div>
      <div className={k('fl-peek-table-scroll')}>
        <table className={k('fl-peek-table')}>
          <thead>
            <tr>
              {Array.from({ length: colCount }, (_, ci) => (
                <th key={ci}>{header[ci] ?? ''}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((row, ri) => (
              <tr key={ri}>
                {Array.from({ length: colCount }, (_, ci) => (
                  <td key={ci}>{row[ci] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * @param props - extracted document and locale.
 * @returns document text, sheets or slides.
 */
export function OfficePreviewBody({ preview, t }: {
  readonly preview: FileOfficePreview
  readonly t: Translate
}): ReactNode {
  const [activeSheet, setActiveSheet] = useState(0)
  const sheets = preview.sheets ?? []
  const sheet = sheets[Math.min(activeSheet, Math.max(0, sheets.length - 1))]

  if ((preview.format === 'xlsx' || preview.format === 'csv') && sheets.length > 0 && sheet !== undefined) {
    return (
      <div className={k('fl-peek-office')} data-file-peek-office="xlsx">
        {sheets.length > 1 && (
          <div className={k('fl-peek-sheet-tabs')} role="tablist">
            {sheets.map((entry, idx) => (
              <Button variant="ghost" size="xs"
                key={`${entry.name}-${idx}`}
                role="tab"
                aria-selected={idx === activeSheet}
                className={k('fl-peek-seg-btn')}
                data-on={idx === activeSheet || undefined}
                onClick={() => { setActiveSheet(idx) }}
              >
                <FileSpreadsheet size={12} aria-hidden="true" />
                <span>{entry.name}</span>
              </Button>
            ))}
          </div>
        )}
        <div className={k('fl-peek-table-scroll')}>
          <table className={k('fl-peek-table')}>
            <tbody>
              {sheet.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (ri === 0 ? <th key={ci}>{cell}</th> : <td key={ci}>{cell}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {preview.truncated === true && <div className={k('fl-peek-empty')}>{t('peek.truncated')}</div>}
      </div>
    )
  }

  if (preview.format === 'pptx' && preview.slides !== undefined && preview.slides.length > 0) {
    return (
      <div className={k('fl-peek-slides')} data-file-peek-office="pptx">
        {preview.slides.map(slide => (
          <section key={slide.index} className={k('fl-peek-slide')}>
            <div className={k('fl-peek-slide-head')}>
              <Presentation size={14} aria-hidden="true" />
              <span>{t('peek.slideIndex', { index: slide.index })}</span>
            </div>
            {slide.lines.map((line, li) => (
              <p key={li} className={k(li === 0 ? 'fl-peek-slide-title' : 'fl-peek-slide-line')}>{line}</p>
            ))}
          </section>
        ))}
      </div>
    )
  }

  if (preview.text !== undefined && preview.text.trim() !== '') {
    return (
      <div className={k('fl-peek-doc')} data-file-peek-office={preview.format}>
        {preview.text.split('\n').map((para, pi) => (
          para.trim() === '' ? null : <p key={pi} className={k('fl-peek-doc-p')}>{para}</p>
        ))}
        {preview.truncated === true && <div className={k('fl-peek-empty')}>{t('peek.truncated')}</div>}
      </div>
    )
  }

  return <EmptyState compact illustration="docs" title={t('peek.noPreview')} body={t('peek.binaryUnavailable')} />
}

/**
 * @param props - workspace file id, store, language and optional side panel action.
 * @returns the viewer within an editor tab or the side panel.
 */
export function FilePreview({ id, ws, t, openInFiles }: {
  readonly id: string
  readonly ws: WorkspaceStore
  readonly t: Translate
  readonly openInFiles?: (id: string) => void
}): ReactNode {
  const fileView = useSyncExternalStore(
    listener => (typeof ws.subscribe === 'function' ? ws.subscribe(listener) : () => undefined),
    () => ws.view('file'),
  )
  const fsTick = useSyncExternalStore(subscribeFs, () => cachedBodyOf(id) ?? '')
  const items = useMemo(() => [...((fileView as { readonly items?: readonly FNode[] } | undefined)?.items ?? [])], [fileView])
  const node = useMemo(() => findFileNode(items, id), [items, id])
  const relPath = useMemo(() => (node === undefined ? id : pathStr(items, node.id) || node.name), [items, node, id])
  const format = useMemo<FilePreviewKind>(
    () => (node === undefined ? 'binary' : classifyFilePreview(node.name, node.kind)),
    [node],
  )
  const isTextFormat = format === 'markdown' || format === 'html' || format === 'csv' || format === 'code'
  const isBinaryFormat = format === 'pdf' || format === 'office' || format === 'image' || format === 'audio' || format === 'video'

  const [mode, setMode] = useState<'preview' | 'raw'>('preview')
  const [copied, setCopied] = useState(false)
  const [pdfZoom, setPdfZoom] = useState(100)
  const [hydratedText, setHydratedText] = useState<{ readonly id: string; readonly rev: number; readonly text: string } | null>(null)
  const [loadingText, setLoadingText] = useState(false)
  const [binary, setBinary] = useState<FileBinaryPayload | null>(null)
  const [loadingBinary, setLoadingBinary] = useState(false)
  const [officePreview, setOfficePreview] = useState<FileOfficePreview | null>(null)
  const [loadingOffice, setLoadingOffice] = useState(false)

  useEffect(() => {
    setMode('preview')
    setCopied(false)
    setPdfZoom(100)
  }, [id])

  // Hydrate text body for Markdown, Code, HTML, and CSV/TSV files.
  useEffect(() => {
    if (node === undefined || !isTextFormat) {
      setLoadingText(false)
      return
    }
    const existing = node.body ?? cachedBodyOf(node.id)
    if (existing !== undefined) {
      setHydratedText({ id: node.id, rev: node.rev, text: existing })
      setLoadingText(false)
      return
    }
    let cancelled = false
    setLoadingText(true)
    const loadText = async (): Promise<void> => {
      try {
        try {
          ensureBody(node.id, node.rev)
        } catch (_unbound: unknown) {
          // Fall back to workspaceStore.read when Files runtime is not bound.
        }
        try {
          const rt = runtime()
          const text = await rt.readBody(node.id)
          if (!cancelled && text !== undefined) {
            setHydratedText({ id: node.id, rev: node.rev, text })
            return
          }
        } catch (_unbound: unknown) {
          // Continue to ws.read fallback below.
        }
        if (typeof ws.read === 'function') {
          const fetched = await ws.read('file', node.id)
          if (!cancelled && fetched.ok && fetched.value !== null && typeof fetched.value.body === 'string') {
            setHydratedText({ id: node.id, rev: node.rev, text: fetched.value.body })
          }
        }
      } finally {
        if (!cancelled) setLoadingText(false)
      }
    }
    void loadText()
    return () => { cancelled = true }
  }, [isTextFormat, node, ws, fsTick])

  // Hydrate binary/media bytes for PDF, Office, Images, Audio, and Video.
  useEffect(() => {
    if (node === undefined || !isBinaryFormat) {
      setBinary(null)
      setLoadingBinary(false)
      return
    }
    let readBinary: ((fileId: string, path: string, name: string) => Promise<FileBinaryPayload | undefined>) | undefined
    try {
      readBinary = runtime().readBinary
    } catch (_unbound: unknown) {
      // Isolated test renders may not bind Files runtime.
    }
    if (readBinary === undefined) {
      setBinary(null)
      setLoadingBinary(false)
      return
    }
    let cancelled = false
    let acquired: FileBinaryPayload | undefined
    setLoadingBinary(true)
    void readBinary(node.id, relPath, node.name).then((payload) => {
      if (cancelled) {
        payload?.revoke?.()
        return
      }
      acquired = payload
      setBinary(payload ?? null)
    }).catch(() => {
      if (!cancelled) setBinary(null)
    }).finally(() => {
      if (!cancelled) setLoadingBinary(false)
    })
    return () => {
      cancelled = true
      acquired?.revoke?.()
    }
  }, [isBinaryFormat, node, relPath])

  // Extract Office (.docx, .xlsx, .pptx) preview once binary base64 bytes arrive.
  useEffect(() => {
    if (node === undefined || format !== 'office' || binary?.base64 === undefined) {
      setOfficePreview(null)
      setLoadingOffice(false)
      return
    }
    let previewOffice: ((name: string, mime: string, dataBase64: string) => Promise<FileOfficePreview | null>) | undefined
    try {
      previewOffice = runtime().previewOffice
    } catch (_unbound: unknown) {
      // No bound runtime.
    }
    if (previewOffice === undefined) {
      setOfficePreview(null)
      setLoadingOffice(false)
      return
    }
    let cancelled = false
    setLoadingOffice(true)
    void previewOffice(node.name, binary.mime, binary.base64).then((result) => {
      if (!cancelled) setOfficePreview(result)
    }).catch(() => {
      if (!cancelled) setOfficePreview(null)
    }).finally(() => {
      if (!cancelled) setLoadingOffice(false)
    })
    return () => { cancelled = true }
  }, [binary, format, node])

  // The file that the system app could not open.
  const [notOpened, setNotOpened] = useState<string | null>(null)

  if (node === undefined) {
    return <EmptyState compact illustration="missing" title={t('peek.notFound')} body={t('peek.notFoundBody')} />
  }

  const textBody = node.body
    ?? cachedBodyOf(node.id)
    ?? (hydratedText !== null && hydratedText.id === node.id ? hydratedText.text : undefined)
  const extBadge = extensionBadgeOf(node.name)
  const sizeBadge = fmtSize(node.size)
  const metaParts = [extBadge, sizeBadge].filter(Boolean)
  const hasModeToggle = format === 'markdown' || format === 'csv' || format === 'html'

  const handleCopy = (): void => {
    if (textBody === undefined) return
    void copyText(textBody).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1600)
    })
  }

  const handleDownload = (): void => {
    if (binary?.url !== undefined) {
      const link = document.createElement('a')
      link.href = binary.url
      link.download = node.name
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      return
    }
    if (textBody !== undefined) {
      downloadBlob(node.name, textBody, mimeOf(node))
    }
  }

  const openSystemApp = async (): Promise<void> => {
    let opened: boolean | undefined
    try {
      opened = await runtime().openWithSystemApp?.(relPath)
    } catch (_unavailable: unknown) {
      // No bound runtime, or the Host refused; both read as not opened.
    }
    setNotOpened(opened === true ? null : node.id)
  }

  /** What a preview shows when the page cannot render the file itself. */
  const fileFallback = (message: 'peek.binaryUnavailable' | 'peek.mediaUnavailable'): ReactNode => (
    <EmptyState
      compact
      illustration="docs"
      title={t(message === 'peek.mediaUnavailable' ? 'peek.mediaFailed' : 'peek.noPreview')}
      body={t(message)}
      hint={notOpened === node.id ? <span role="alert">{t('openInAppUnavailable')}</span> : undefined}
      action={<Button variant="primary" onClick={() => { void openSystemApp() }}>{t('openWithSystemApp')}</Button>}
    />
  )

  return (
    <div className={k('fl-peek')} data-file-peek={node.id} data-file-peek-format={format}>
      {openInFiles && <div className={k('fl-peek-head')}>
        <div className={k('fl-peek-title-row')}>
          <span className={k('fl-peek-icon')} aria-hidden="true"><FileTypeIcon path={node.name} size={16} /></span>
          <div className={k('fl-peek-title-col')}>
            <h2 className={k('fl-peek-title')}>{node.name}</h2>
            <div className={k('fl-peek-sub')}>
              <span className={k('trunc')}>{relPath}</span>
              {metaParts.length > 0 && <span className={k('fl-peek-badge')}>{metaParts.join(' · ')}</span>}
            </div>
          </div>
        </div>
        <div className={k('fl-peek-actions')}>
          {hasModeToggle && (
            <div className={k('fl-peek-seg')} role="tablist">
              <Button variant="ghost" size="xs"
                role="tab"
                aria-selected={mode === 'preview'}
                className={k('fl-peek-seg-btn')}
                data-on={mode === 'preview' || undefined}
                onClick={() => { setMode('preview') }}
              >
                {t('peek.modePreview')}
              </Button>
              <Button variant="ghost" size="xs"
                role="tab"
                aria-selected={mode === 'raw'}
                className={k('fl-peek-seg-btn')}
                data-on={mode === 'raw' || undefined}
                onClick={() => { setMode('raw') }}
              >
                {t('peek.modeRaw')}
              </Button>
            </div>
          )}
          {isTextFormat && (
            <Button variant="ghost" size="xs" disabled={textBody === undefined} onClick={handleCopy} aria-label={copied ? t('peek.copied') : t('peek.copy')}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copied ? t('peek.copied') : t('peek.copy')}</span>
            </Button>
          )}
          <Button variant="ghost" size="xs" disabled={textBody === undefined && binary === null} onClick={handleDownload} aria-label={t('download')}>
            <Download size={14} aria-hidden="true" />
            <span>{t('download')}</span>
          </Button>
          <Button variant="secondary" size="xs" onClick={() => { openInFiles(node.id) }}>
            <ExternalLink size={14} aria-hidden="true" />
            <span>{t('peek.openInFiles')}</span>
          </Button>
        </div>
      </div>}

      <div className={k('fl-peek-body')}>
        <div className={k('fl-peek-stage')} data-file-peek-stage="">
          {isTextFormat ? (
            loadingText && textBody === undefined ? (
              <EditorSkeleton />
            ) : textBody === undefined ? (
              <EmptyState compact illustration="docs" title={t('entity.emptyPreview')} body={t('peek.noTextBody')} />
            ) : format === 'markdown' && mode === 'preview' ? (
              <div className={k('fl-peek-md')} data-file-peek-markdown="">
                <MarkdownText text={textBody} labels={{ code: { copyLabel: t('copyCode'), copiedLabel: t('copiedCode') }, footnotes: t('footnotes') }} variant="compact" />
              </div>
            ) : format === 'html' && mode === 'preview' ? (
              <iframe className={k('fl-peek-iframe')} title={node.name} sandbox="" srcDoc={textBody} />
            ) : format === 'csv' && mode === 'preview' ? (
              <CsvTablePreview text={textBody} delimiter={node.name.toLowerCase().endsWith('.tsv') ? '\t' : ','} t={t} />
            ) : (
              <CodeBlockPreview node={node} text={textBody} />
            )
          ) : loadingBinary || loadingOffice ? (
            <EditorSkeleton />
          ) : format === 'image' ? (
            <ImageView file={node} src={binary?.url} />
          ) : format === 'pdf' ? (
            binary !== null ? (
              <div className={k('fl-peek-pdf')} data-file-peek-pdf="">
                <div className={k('fl-peek-pdf-bar')}>
                  <IconButton size="xs" icon={Minus} label={t('peek.zoomOut')} onClick={() => { setPdfZoom(z => Math.max(50, z - 15)) }} />
                  <span className={k('fl-peek-zoom-txt')}>{`${pdfZoom}%`}</span>
                  <IconButton size="xs" icon={Plus} label={t('peek.zoomIn')} onClick={() => { setPdfZoom(z => Math.min(200, z + 15)) }} />
                  <Button variant="ghost" size="xs" onClick={() => { setPdfZoom(100) }}>{t('peek.zoomReset')}</Button>
                </div>
                <iframe
                  src={binary.url}
                  title={node.name}
                  className={k('fl-peek-iframe')}
                  style={pdfZoom === 100 ? undefined : { transform: `scale(${pdfZoom / 100})`, transformOrigin: 'top center' }}
                />
              </div>
            ) : (
              fileFallback('peek.binaryUnavailable')
            )
          ) : format === 'office' ? (
            officePreview !== null && officePreview.format !== 'unsupported' ? (
              <OfficePreviewBody preview={officePreview} t={t} />
            ) : (
              fileFallback('peek.binaryUnavailable')
            )
          ) : format === 'audio' ? (
            binary !== null ? (
              <div className={k('fl-peek-media')} data-file-peek-audio="">
                <audio controls src={binary.url} className={k('fl-peek-audio')} />
              </div>
            ) : (
              fileFallback('peek.mediaUnavailable')
            )
          ) : format === 'video' ? (
            binary !== null ? (
              <div className={k('fl-peek-media')} data-file-peek-video="">
                <video controls src={binary.url} className={k('fl-peek-video')} />
              </div>
            ) : (
              fileFallback('peek.mediaUnavailable')
            )
          ) : (
            fileFallback('peek.binaryUnavailable')
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Multi-format SidePeek preview component registered for the `'file'` peek kind.
 * Wraps the preview body in {@link FilesProvider} so nested viewers (such as {@link ImageView}) inherit locale copy.
 * @param props - peek target id, workspace store, translator, and full-page opener.
 * @returns rich multi-format file preview panel body.
 */
export function FilePeek(props: FilePeekProps): ReactNode {
  return (
    <FilesProvider t={props.t}>
      <FilePreview {...props} />
    </FilesProvider>
  )
}
