/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Skeleton } from './kit.ts'

import { useT } from './runtime.tsx'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { FNode } from './data.ts'
import { highlight, renderMd } from './parts.tsx'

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
export function CodeEditor({ file, text, readOnly, onChange, onCursor, label, jumpLine }: { file: FNode; text: string; readOnly?: boolean; onChange: (v: string) => void; onCursor: (p: { ln: number; col: number }) => void; label: string; jumpLine?: { line: number; seq: number } | undefined }) {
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

/** Image viewer on a transparency checkerboard (the lab has no pixel data: a generated picture stands in). */
export function ImageView({ file }: { file: FNode }) {
  return (
    <div className={k('fl-img')}>
      <svg viewBox="0 0 320 200" role="img" aria-label={file.name}>
        <defs><linearGradient id="fl-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--dsx-ring-stroke)" stopOpacity=".55" /><stop offset="1" stopColor="var(--dsx-info-dot)" stopOpacity=".45" /></linearGradient></defs>
        <rect width="320" height="200" rx="6" fill="url(#fl-sky)" />
        <circle cx="236" cy="56" r="22" fill="var(--dsw-text-1)" opacity=".7" />
        <path d="M0 200V150l70-52 56 40 62-70 132 92v40z" fill="var(--dsx-surface)" opacity=".55" />
        <path d="M0 200v-26l80-34 70 26 60-30 110 50v14z" fill="var(--dsx-surface)" opacity=".8" />
      </svg>
    </div>
  )
}

/** Loading skeleton for an editor whose file is still being read. */
export function EditorSkeleton() {
  return <div className={k('fl-sk')} aria-busy="true">{[62, 38, 74, 52, 28, 66, 44, 58].map((w, i) => <Skeleton key={i} w={`${w}%`} h={12} delay={0} />)}</div>
}
