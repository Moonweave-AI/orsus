/* oxlint-disable @stylistic/max-len, @stylistic/member-delimiter-style, typescript/no-non-null-assertion -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../kit/types.ts'
import { Button } from '../Button.tsx'
import { Badge } from '../kit/Badge.tsx'
import { I } from '../kit/Icon.tsx'
import { cx } from '../kit/cx.ts'
import { useLabT } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Lock, ShieldAlert, WifiOff } from 'lucide-react'
import { CollapsedSummary } from '../kit/shared/Focus.tsx'
import { keyHint } from '../ShortcutKeys.tsx'

export interface DecisionOption { id: string; label: string; desc?: string | undefined; recommended?: boolean | undefined; decline?: boolean | undefined }
export type DecisionLock = { kind: 'offline' | 'denied' | 'viewer'; title: string; body: string; actions?: ReactNode | undefined }
export type DecisionStyle = 'list' | 'buttons' | 'ack'

/**
 * The single decision card used by Inbox, Home, Messages and Session. Header (icon tile, kind label, risk badge), risk note, preview slot, then the answer area:
 * `ack` = plain acknowledgement for info and update items (summary, optional link, one "Got it" / "Mark read" button, no risk); `list` = numbered option rows with descriptions, a Suggested tag and an optional free-text answer (questions); `buttons` = primary/secondary/ghost buttons with number keys (approvals, drafts, reviews, failures), optional note field.
 * A `lock` replaces the answer area (offline, permission denied, or `viewer`: the member can read but not decide) and disables number keys. Risk colors the border (medium warning, high danger). Number keys 1-9 pick an option when focus is inside the card, or anywhere with `globalKeys`; `D` picks the option marked `decline`; Cmd/Ctrl+Enter picks the recommended one. Esc never decides.
 * Focus on entry: `header={false}` drops the icon/kind header (the page already shows the title) and moves the risk badge into the reason line; `reason` is that one line (`riskNote` is appended to it, so the risk sentence lives there). `context` (e.g. recent conversation) and `details` (arguments) render as one-line CollapsedSummary rows, closed by default; `contextLabel`/`contextState` and `detailsLabel`/`detailsState` name them (state shows a count or value). `focusKey` remembers the user's open/closed choice per page. High risk, failures and locks are never collapsed.
 */
export function DecisionPanel({ icon, kindLabel, risk, riskLabel, riskNote, failedLabel, preview, options, onChoose, answerStyle = 'buttons', freeText, note, lock, globalKeys, className, summary, link, header = true, reason, context, contextLabel, contextState, details, detailsLabel, detailsState, focusKey, defaultOpen }: { defaultOpen?: boolean | undefined; header?: boolean | undefined; reason?: ReactNode | undefined; context?: ReactNode | undefined; contextLabel?: ReactNode | undefined; contextState?: ReactNode | undefined; details?: ReactNode | undefined; detailsLabel?: ReactNode | undefined; detailsState?: ReactNode | undefined; focusKey?: string | undefined; summary?: ReactNode | undefined; link?: { label: string; onClick: () => void } | undefined
  icon?: LabIcon | undefined
  kindLabel: string
  risk?: 'low' | 'medium' | 'high' | undefined
  riskLabel?: string | undefined
  riskNote?: ReactNode | undefined
  failedLabel?: string | undefined
  preview?: ReactNode | undefined
  options: DecisionOption[]
  onChoose: (o: DecisionOption, extra?: { text?: string | undefined; note?: string | undefined }  ) => void
  answerStyle?: DecisionStyle | undefined
  freeText?: { placeholder: string } | undefined
  note?: { placeholder: string } | undefined
  lock?: DecisionLock | undefined
  globalKeys?: boolean | undefined
  className?: string | undefined
}) {
  const t = useLabT()
  const ref = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(''); const [nt, setNt] = useState('')
  const optsRef = useRef({ options, onChoose, lock, nt })
  optsRef.current = { options, onChoose, lock, nt }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const c = optsRef.current; if (c.lock) return
      const tgt = e.target as HTMLElement | null
      if (tgt?.closest('input,textarea,[contenteditable]:not([contenteditable="false"])')) return
      if (!globalKeys && !ref.current?.contains(tgt)) return
      const n = Number(e.key); const rec = c.options.find(o => o.recommended); const dec = c.options.find(o => o.decline)
      if (!e.metaKey && !e.ctrlKey && !e.altKey && n >= 1 && n <= c.options.length) { e.preventDefault(); c.onChoose(c.options[n - 1]!, { note: c.nt || undefined }) }
      else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && rec) { e.preventDefault(); c.onChoose(rec, { note: c.nt || undefined }) }
      else if (!e.metaKey && !e.ctrlKey && (e.key === 'd' || e.key === 'D') && dec) { e.preventDefault(); c.onChoose(dec) }
    }
    document.addEventListener('keydown', key); return () =>{  document.removeEventListener('keydown', key) }
  }, [globalKeys])
  return (
    <div ref={ref} className={cx(css.dp, className)} tabIndex={-1} data-risk={risk && risk !== 'low' ? risk : undefined} data-headless={!header || undefined}>
      {header && <div className={css.dpH}>
        <span className={css.tile}><I icon={risk === 'high' ? ShieldAlert : (icon ?? ShieldAlert)} /></span>
        <span className={cx(css.tUi, css.c1, css.grow)}>{kindLabel}</span>
        {risk && riskLabel && <Badge v={risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : 'success'}>{riskLabel}</Badge>}
        {failedLabel && <Badge v="danger">{failedLabel}</Badge>}
      </div>}
      {(reason || riskNote || (!header && ((risk && risk !== 'low' && riskLabel) || failedLabel))) && (
        <p className={cx(css.dpNote, css.dpReason, css.tUiReg, css.c2)}>
          {!header && risk && risk !== 'low' && riskLabel && <Badge v={risk === 'high' ? 'danger' : 'warning'}>{riskLabel}</Badge>}
          {!header && failedLabel && <Badge v="danger">{failedLabel}</Badge>}
          {reason}{reason && riskNote ? ' ' : ''}{riskNote}
        </p>
      )}
      {summary && <p className={cx(css.dpNote, css.tBody, css.c2)} style={{ margin: 0 }}>{summary}</p>}
      {context && <CollapsedSummary className={css.dpFold} label={contextLabel ?? t('recentConversation')} state={contextState} defaultOpen={defaultOpen} pageKey={focusKey ? `${focusKey}.context` : undefined}>{context}</CollapsedSummary>}
      {preview && <div className={css.dpPre}>{preview}</div>}
      {details && <CollapsedSummary className={css.dpFold} label={detailsLabel ?? t('details')} state={detailsState} defaultOpen={defaultOpen} pageKey={focusKey ? `${focusKey}.details` : undefined}>{details}</CollapsedSummary>}
      {lock ? (
        <div className={css.dpBlock} data-kind={lock.kind}>
          <span className={css.dpBlockIc}>{lock.kind === 'denied' || lock.kind === 'viewer' ? <Lock size={16} strokeWidth={1.5} /> : <WifiOff size={16} strokeWidth={1.5} />}</span>
          <div className={cx(css.col, css.grow)} style={{ gap: 2, minWidth: 0 }}><span className={cx(css.tUi, css.c1)}>{lock.title}</span><span className={cx(css.tUiReg, css.c2)}>{lock.body}</span>{lock.actions && <div className={css.row} style={{ gap: 8, marginTop: 8 }}>{lock.actions}</div>}</div>
        </div>
      ) : answerStyle === 'ack' ? (
        <div className={css.dpF}>{link && <Button size="md" variant="ghost" className={css.dpEnd} onClick={link.onClick}>{link.label}</Button>}{options[0] && <Button size="md" variant="secondary" onClick={() =>{  onChoose(options[0]!) }}><span className={css.kbd}>1</span>{options[0].label}</Button>}</div>
      ) : answerStyle === 'list' ? (
        <div className={css.dpOpts} role="group">
          {options.map((o, k) => (
            <button key={o.id} type="button" className={css.dpOpt} data-rec={!!o.recommended} onClick={() =>{  onChoose(o) }}>
              <span className={css.n}>{k + 1}</span>
              <span className={cx(css.col, css.grow)} style={{ gap: 1 }}><span className={cx(css.tUi, css.c1)}>{o.label}</span>{o.desc && <span className={cx(css.tCaption, css.c3)}>{o.desc}</span>}</span>
              {o.recommended && <span className={css.tCaption} style={{ color: 'var(--dsw-accent-text)' }}>{t('suggested')}</span>}
              {o.recommended && <span className={css.kbd}>{keyHint('⌘↵')}</span>}{o.decline && <span className={css.kbd}>{t('kbdDeny')}</span>}
            </button>
          ))}
          {freeText && <form className={css.dpElse} onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (v) { onChoose({ id: 'text', label: v }, { text: v }); setText('') } }}><input value={text} onChange={(e) =>{  setText(e.target.value) }} placeholder={freeText.placeholder} aria-label={freeText.placeholder} /></form>}
        </div>
      ) : (
        <>
          {note && <label className={css.dpNoteIn}><input value={nt} onChange={(e) =>{  setNt(e.target.value) }} placeholder={note.placeholder} /></label>}
          <div className={css.dpF}>
            {options.map((o, k) => <Button key={o.id} size="md" variant={o.recommended ? 'primary' : o.decline ? 'ghost' : 'secondary'} className={o.decline && !o.recommended ? css.dpEnd : undefined} onClick={() =>{  onChoose(o, { note: nt || undefined }) }}><span className={cx(css.kbd, o.recommended && css.kbdPrimary)}>{o.decline ? t('kbdDeny') : o.recommended ? keyHint('⌘↵') : k + 1}</span>{o.label}</Button>)}
          </div>
        </>
      )}
    </div>
  )
}

/** Mono command box for DecisionPanel `preview`. `danger` colors error text. */
export function CommandPreview({ children, danger }: { children: ReactNode; danger?: boolean | undefined }) { return <pre className={cx(css.dpCmd, css.mono)} style={danger ? { color: 'var(--dsw-danger-fg)' } : undefined}>{children}</pre> }
/** Message draft box: key/value header rows then body text. */
export function DraftPreview({ fields, body }: { fields: [string, string][]; body: string }) {
  return <div className={css.dpMail}><div className={css.dpMailK}>{fields.map(([k, v]) => <span key={k} style={{ display: 'contents' }}><span className={css.c3}>{k}</span><span className={css.c1}>{v}</span></span>)}</div><p className={cx(css.tBody, css.c2)} style={{ marginTop: 8 }}>{body}</p></div>
}
/** Diff summary: caption plus a file list with +/- counts. */
export function DiffPreview({ caption, files }: { caption: ReactNode; files: [string, number, number][] }) {
  return <><div className={cx(css.tCaption, css.c3)}>{caption}</div><div className={cx(css.dpFiles, css.mono)}>{files.map(([f, a, d]) => <div key={f} className={css.dpFile}><span className={cx(css.grow, css.trunc, css.c1)}>{f}</span><span className={css.dlAdd}>+{a}</span><span className={css.dlDel}>−{d}</span></div>)}</div></>
}
