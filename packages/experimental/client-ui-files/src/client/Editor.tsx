/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Button, EmptyState, IconButton, Skeleton } from './kit.ts'

import { runtime, useT, type FileBinaryPayload } from './runtime.tsx'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Download, Maximize2, Minus, Plus, X } from 'lucide-react'
import { pathStr, type FNode } from './data.ts'
import { highlight, renderMd } from './parts.tsx'
import { cachedBodyOf, withLineEndingsOf } from './store.ts'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'

const LH = 20; const PAD = 10
const posOf = (text: string, at: number) => { const before = text.slice(0, at); const nl = before.lastIndexOf('\n'); return { ln: before.split('\n').length, col: at - nl } }

const applyIndent = (val: string, start: number, end: number, shift: boolean): { value: string; start: number; end: number } => {
  if (!shift) {
    if (!val.slice(start, end).includes('\n')) {
      return { value: `${val.slice(0, start)}  ${val.slice(end)}`, start: start + 2, end: end + 2 }
    }
    const lineStart = val.lastIndexOf('\n', start - 1) + 1
    const block = val.slice(lineStart, end)
    const lines = block.split('\n')
    const indented = lines.map(l => `  ${l}`).join('\n')
    return { value: val.slice(0, lineStart) + indented + val.slice(end), start: start + 2, end: end + lines.length * 2 }
  }
  const lineStart = val.lastIndexOf('\n', start - 1) + 1
  const rawEnd = val.indexOf('\n', end)
  const lineEnd = rawEnd < 0 ? val.length : rawEnd
  const lines = val.slice(lineStart, lineEnd).split('\n')
  let firstRemoved = 0
  let totalRemoved = 0
  const outdented = lines.map((l, idx) => {
    const m = /^(?:  | |\t)/.exec(l)
    const rm = m ? m[0].length : 0
    if (idx === 0) firstRemoved = rm
    totalRemoved += rm
    return l.slice(rm)
  }).join('\n')
  const nextStart = Math.max(lineStart, start - firstRemoved)
  const nextEnd = Math.max(nextStart, end - totalRemoved)
  return { value: val.slice(0, lineStart) + outdented + val.slice(lineEnd), start: nextStart, end: nextEnd }
}

/**
 * Source editor: line-number gutter, current-line tint, monospace text and light syntax tinting (a transparent textarea over a tinted layer, no wrapping so line numbers stay exact). Supports Tab / Shift+Tab indentation and line jumping. `onCursor` reports Ln and Col to the status bar.
 */
export function CodeEditor({ file, text: stored, readOnly, onChange: store, onCursor, label, jumpLine }: { file: { id: string; kind: FNode['kind']; name: string }; text: string; readOnly?: boolean; onChange: (v: string) => void; onCursor: (p: { ln: number; col: number }) => void; label: string; jumpLine?: { line: number; seq: number } | undefined }) {
  // Offsets in the text field count every line break as one character.
  const text = stored.replaceAll('\r\n', '\n')
  const onChange = (value: string): void => { store(withLineEndingsOf(stored, value)) }
  const ta = useRef<HTMLTextAreaElement>(null)
  const pendingSel = useRef<{ start: number; end: number } | null>(null)
  const handledJump = useRef<number>(0)
  const [sc, setSc] = useState({ top: 0, left: 0 }); const [ln, setLn] = useState(1)
  const total = text.split('\n').length; const digits = String(total).length
  const report = () => { const el = ta.current as HTMLTextAreaElement; const p = posOf(el.value, el.selectionStart); setLn(p.ln); onCursor(p) }
  useLayoutEffect(() => {
    if (jumpLine && handledJump.current !== jumpLine.seq) return
    report()
  }, [file.id])
  useLayoutEffect(() => {
    if (!pendingSel.current || !ta.current) return
    const { start, end } = pendingSel.current
    pendingSel.current = null
    ta.current.setSelectionRange(start, end)
    const p = posOf(ta.current.value, start)
    setLn(p.ln)
    onCursor(p)
  }, [text])
  useLayoutEffect(() => {
    if (!jumpLine || handledJump.current === jumpLine.seq) return
    const el = ta.current
    if (!el) return
    const lines = text.split('\n')
    const clamped = Math.max(1, Math.min(jumpLine.line, lines.length))
    let offset = 0
    for (let i = 0; i < clamped - 1; i++) offset += (lines[i]?.length ?? 0) + 1
    handledJump.current = jumpLine.seq
    el.focus()
    el.setSelectionRange(offset, offset)
    const top = Math.max(0, (clamped - 1) * LH - Math.max(0, (el.clientHeight - LH) / 2))
    el.scrollTop = top
    setSc(prev => ({ ...prev, top }))
    setLn(clamped)
    onCursor({ ln: clamped, col: 1 })
  }, [jumpLine?.seq, jumpLine?.line, file.id])
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || readOnly) return
    e.preventDefault()
    const el = e.currentTarget
    const next = applyIndent(el.value, el.selectionStart, el.selectionEnd, e.shiftKey)
    if (next.value === el.value) return
    pendingSel.current = { start: next.start, end: next.end }
    onChange(next.value)
  }
  return (
    <div className={k('fl-code')} style={{ ['--gw' as string]: `${Math.max(2, digits) * 8 + 28}px` }}>
      <div className={k('fl-gut')} aria-hidden><div style={{ transform: `translateY(${PAD - sc.top}px)` }}>{Array.from({ length: total }, (_, i) => <span key={i} data-cur={i + 1 === ln || undefined}>{i + 1}</span>)}</div></div>
      <div className={k('fl-edwrap')}>
        <div className={k('fl-curline')} aria-hidden style={{ transform: `translateY(${PAD + (ln - 1) * LH - sc.top}px)` }} />
        <pre className={k('fl-hl')} aria-hidden style={{ transform: `translate(${-sc.left}px, ${PAD - sc.top}px)` }}>{highlight(file.kind, text, file.name)}{'\n'}</pre>
        <textarea ref={ta} className={k('fl-ta')} value={text} readOnly={readOnly} spellCheck={false} wrap="off" aria-label={label} aria-readonly={readOnly || undefined}
          onKeyDown={handleKeyDown}
          onChange={(e) => { onChange(e.target.value); report() }} onSelect={report} onKeyUp={report} onClick={report}
          onScroll={e => setSc({ top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft })} />
      </div>
    </div>
  )
}

/** Live preview of a Markdown or HTML source; it follows the source text (and its unsaved draft). */
export function LivePreview({ file, text }: { file: FNode; text: string }) {
  const t = useT()
  return file.kind === 'html' ? <iframe className={k('fl-frame')} title={t('preview')} sandbox="" srcDoc={text} /> : <div className={k('fl-md')} tabIndex={0} aria-label={t('preview')}>{renderMd(text)}</div>
}

function inlineImageSrcOf(file: FNode): string | undefined {
  const raw = (file.body ?? cachedBodyOf(file.id))?.trim()
  if (raw === undefined || raw === '') return undefined
  if (/^(?:data:image\/|https?:\/\/|blob:)/iu.test(raw)) return raw
  if (/^<svg[\s>]/iu.test(raw) || (file.name.toLowerCase().endsWith('.svg') && raw.includes('<svg'))) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`
  }
  return undefined
}

/**
 * Image viewer on a transparency checkerboard rendering real image bytes or URLs with error fallback and lightbox zoom.
 * @param props - target image file node and optional resolved media URL override.
 * @returns interactive image viewer with zoom controls and lightbox preview.
 */
export function ImageView({ file, src }: { readonly file: FNode; readonly src?: string | undefined }) {
  const t = useT()
  const inlineSrc = src ?? inlineImageSrcOf(file)
  const [loaded, setLoaded] = useState<FileBinaryPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [lightbox, setLightbox] = useState(false)

  useEffect(() => {
    setFailed(false)
    setZoom(100)
    setLightbox(false)
    if (inlineSrc !== undefined) {
      setLoaded(null)
      setLoading(false)
      return
    }
    let readBinary: ((id: string, relativePath: string, name: string) => Promise<FileBinaryPayload | undefined>) | undefined
    let relPath = file.name
    try {
      const rt = runtime()
      readBinary = rt.readBinary
      const nodes = rt.ws.all('file') as FNode[]
      const computed = pathStr(nodes, file.id)
      if (computed !== '') relPath = computed
    } catch (_unbound: unknown) {
      // Isolated unit tests may render ImageView without a bound Files runtime.
    }
    if (readBinary === undefined) {
      setLoaded(null)
      setLoading(false)
      return
    }
    let cancelled = false
    let acquired: FileBinaryPayload | undefined
    setLoading(true)
    void readBinary(file.id, relPath, file.name).then((payload) => {
      if (cancelled) {
        payload?.revoke?.()
        return
      }
      acquired = payload
      setLoaded(payload ?? null)
      if (payload === undefined) setFailed(true)
    }).catch(() => {
      if (!cancelled) setFailed(true)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => {
      cancelled = true
      acquired?.revoke?.()
    }
  }, [file.id, file.name, inlineSrc])

  useEffect(() => {
    if (!lightbox) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !isComposingKey(event)) setLightbox(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [lightbox])

  const resolvedSrc = inlineSrc ?? loaded?.url

  if (loading && resolvedSrc === undefined) {
    return <EditorSkeleton />
  }

  return (
    <div className={k('fl-img')} data-image-view={file.id}>
      {resolvedSrc !== undefined && !failed ? (
        <>
          <div className={k('fl-img-bar')}>
            <IconButton size="xs" icon={Minus} label={t('peek.zoomOut')} onClick={() => { setZoom(z => Math.max(25, z - 25)) }} />
            <Button variant="ghost" size="xs" aria-label={t('peek.zoomReset')} onClick={() => { setZoom(100) }}>{`${zoom}%`}</Button>
            <IconButton size="xs" icon={Plus} label={t('peek.zoomIn')} onClick={() => { setZoom(z => Math.min(300, z + 25)) }} />
            <IconButton size="xs" icon={Maximize2} label={t('preview')} onClick={() => { setLightbox(true) }} />
            <a href={resolvedSrc} download={file.name} className={k('fl-img-btn')} aria-label={t('download')}><Download size={14} /></a>
          </div>
          <div className={k('fl-img-stage')}>
            <img
              src={resolvedSrc}
              alt={file.name}
              className={k('fl-img-el')}
              style={zoom === 100 ? undefined : { transform: `scale(${zoom / 100})`, transformOrigin: 'center center' }}
              onClick={() => { setLightbox(true) }}
              onError={() => { setFailed(true) }}
            />
          </div>
          {lightbox && (
            <div
              className={k('fl-lightbox')}
              role="dialog"
              aria-modal="true"
              aria-label={file.name}
              onClick={() => { setLightbox(false) }}
            >
              <span className={k('fl-lightbox-close')} onClick={(event) => { event.stopPropagation() }}>
                <IconButton size="md" icon={X} label={t('peek.closeLightbox')} onClick={() => { setLightbox(false) }} />
              </span>
              <img
                src={resolvedSrc}
                alt={file.name}
                className={k('fl-lightbox-img')}
                onClick={(event) => { event.stopPropagation() }}
              />
            </div>
          )}
        </>
      ) : (
        <EmptyState compact illustration="docs" title={t('peek.imageUnavailable')} body={file.name} />
      )}
    </div>
  )
}

/** Loading skeleton for an editor whose file is still being read. */
export function EditorSkeleton() {
  return <div className={k('fl-sk')} aria-busy="true">{[62, 38, 74, 52, 28, 66, 44, 58].map((w, i) => <Skeleton key={i} width={`${w}%`} height={12} delayMs={0} />)}</div>
}
