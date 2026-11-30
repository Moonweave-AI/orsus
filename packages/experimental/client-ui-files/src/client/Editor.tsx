/* oxlint-disable @stylistic/max-len, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls. */
import { k } from './cx.ts'
import { Skeleton } from './kit.ts'

import { useT } from './runtime.tsx'
import { useLayoutEffect, useRef, useState } from 'react'
import type { FNode } from './data.ts'
import { highlight, renderMd } from './parts.tsx'

const LH = 20; const PAD = 10
const posOf = (text: string, at: number) => { const before = text.slice(0, at); const nl = before.lastIndexOf('\n'); return { ln: before.split('\n').length, col: at - nl } }

/**
 * Source editor: line-number gutter, current-line tint, monospace text and a light syntax tint for Markdown, HTML and CSV (a transparent textarea over a tinted layer, no wrapping so line numbers stay exact). No toolbar and no mode switch: Cmd+S saves, the tab dot shows unsaved state. `onCursor` reports Ln and Col to the status bar.
 */
export function CodeEditor({ file, text, readOnly, onChange, onCursor, label }: { file: FNode; text: string; readOnly?: boolean; onChange: (v: string) => void; onCursor: (p: { ln: number; col: number }) => void; label: string }) {
  const ta = useRef<HTMLTextAreaElement>(null)
  const [sc, setSc] = useState({ top: 0, left: 0 }); const [ln, setLn] = useState(1)
  const total = text.split('\n').length; const digits = String(total).length
  const report = () => { const el = ta.current as HTMLTextAreaElement; const p = posOf(el.value, el.selectionStart); setLn(p.ln); onCursor(p) }
  useLayoutEffect(() => { report() }, [file.id])
  return (
    <div className={k('fl-code')} style={{ ['--gw' as string]: `${Math.max(2, digits) * 8 + 28}px` }}>
      <div className={k('fl-gut')} aria-hidden><div style={{ transform: `translateY(${PAD - sc.top}px)` }}>{Array.from({ length: total }, (_, i) => <span key={i} data-cur={i + 1 === ln || undefined}>{i + 1}</span>)}</div></div>
      <div className={k('fl-edwrap')}>
        <div className={k('fl-curline')} aria-hidden style={{ transform: `translateY(${PAD + (ln - 1) * LH - sc.top}px)` }} />
        <pre className={k('fl-hl')} aria-hidden style={{ transform: `translate(${-sc.left}px, ${PAD - sc.top}px)` }}>{highlight(file.kind, text)}{'\n'}</pre>
        <textarea ref={ta} className={k('fl-ta')} value={text} readOnly={readOnly} spellCheck={false} wrap="off" aria-label={label} aria-readonly={readOnly || undefined}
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
        <defs><linearGradient id="fl-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--c-accent-dot)" stopOpacity=".55" /><stop offset="1" stopColor="var(--c-info-dot)" stopOpacity=".45" /></linearGradient></defs>
        <rect width="320" height="200" rx="6" fill="url(#fl-sky)" />
        <circle cx="236" cy="56" r="22" fill="var(--c-text-1)" opacity=".7" />
        <path d="M0 200V150l70-52 56 40 62-70 132 92v40z" fill="var(--c-bg-canvas)" opacity=".55" />
        <path d="M0 200v-26l80-34 70 26 60-30 110 50v14z" fill="var(--c-bg-canvas)" opacity=".8" />
      </svg>
    </div>
  )
}

/** Loading skeleton for an editor whose file is still being read. */
export function EditorSkeleton() {
  return <div className={k('fl-sk')} aria-busy="true">{[62, 38, 74, 52, 28, 66, 44, 58].map((w, i) => <Skeleton key={i} w={`${w}%`} h={12} delay={0} />)}</div>
}
