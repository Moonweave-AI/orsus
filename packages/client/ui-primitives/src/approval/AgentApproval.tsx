/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { Button } from '../Button.tsx'
import { Badge } from '../kit/Badge.tsx'
import { I } from '../kit/Icon.tsx'
import { cx } from '../kit/cx.ts'
import { useLabT } from '../kit/shared/copy.ts'
import { useLabToast } from '../kit/shared/toast.tsx'
import css from '../kit/kit.module.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Lock, ShieldAlert, Undo2 } from 'lucide-react'
import { Dropdown } from '../kit/shared/Popover.tsx'
import { isComposingKey } from '../keyboard-composition.ts'
import { isBehindModal } from '../useModalLayer.ts'
import { keyHint } from '../ShortcutKeys.tsx'

/** How long an Allow lasts for a repeatable action: this time only, for the session, for 1 hour, or always. Session, 1 hour, and always create an allowance that is listed with Revoke in Settings › Agents and on the agent's Access tab. */
export type ApprovalScope = 'once' | 'session' | 'hour' | 'always'
/** Who acts: name for sentences, avatar node for the card header, and whether a person asks, such as through their own automation. */
export interface Actor { name: string; avatar: ReactNode; kind?: 'agent' | 'human' | undefined }

/** Fixed option labels (locale files). zh: 仅此一次, 本会话内, 1 小时内, 始终允许, 允许, 拒绝. */
/** Dictionary keys of the approval option labels. */
export const APPROVAL_KEYS = { once: 'approvalOnce', session: 'approvalSession', hour: 'approvalHour', always: 'approvalAlways', allow: 'allow', deny: 'deny' } as const

/**
 * The only approval card for a sensitive action an agent wants to take (AUTHORITY.md). Layout: header (actor avatar, title, risk badge), one consequence line, optional facts and preview, then Allow (primary, Cmd/Ctrl+Enter) and Deny (D). Esc never decides.
 * Only repeatable actions (run code, terminal input, plugin write, widen a run) get a small menu next to Allow: this time, this session, 1 hour. One-off actions (permanent delete, access change, retire, install, invite) have only Allow and Deny and never create an allowance.
 * Only members decide, and an agent never decides its own request: when `approver` equals the `actor.name` of an agent, Allow is disabled with the reason in its tooltip. Approvals live in the Inbox; pages show an ApprovalBanner instead of this card. After answering, the card folds to one line ("Allowed by Chika for 1 hour" or "Denied") with Revoke / Undo.
 * @param actor Agent asking. @param title What it wants, in plain words, with the target. @param consequence One line about what is affected. @param rows Optional facts as key/value rows. @param risk Border color and badge. @param repeatable Shows the this time / session / 1 hour menu. @param scopes Lasting choices the menu offers, in display order; default all four. @param approver Name of the member answering, default "Chika". @param preview Command, diff or draft preview. @param lock Viewer lock replacing the buttons. @param globalKeys Keys work from anywhere on the page. @param fold Fold to a one-line record after answering (default true; false: the card disappears). @param onDecide Called with the decision and scope (`once` unless a menu item was picked). @param jobScoped The session lasting choice ends with this job, and is worded so. @param similar What a lasting choice also covers, in the reader's language; it offers the lasting choices like `repeatable` and is shown under the buttons. @param onRevoke Called when the answer is taken back.
 */
export function AgentApproval({ actor, title, consequence, why, rows, risk = 'medium', repeatable = false, scopes = ['once', 'session', 'hour', 'always'], approver = 'Chika', preview, lock, globalKeys, fold = true, jobScoped = false, similar, onDecide, onRevoke }: { actor: Actor; title: string; consequence?: string | undefined; /** Alias of `consequence`. */ why?: string | undefined; rows?: [string, ReactNode][] | undefined; risk?: 'low' | 'medium' | 'high' | undefined; repeatable?: boolean | undefined; scopes?: readonly ApprovalScope[] | undefined; approver?: string | undefined; preview?: ReactNode | undefined; lock?: { title: string; body: string } | undefined; globalKeys?: boolean | undefined; fold?: boolean | undefined; jobScoped?: boolean | undefined; similar?: string | undefined; onDecide?: ((d: { decision: 'allow' | 'deny'; scope: ApprovalScope }) => void) | undefined; onRevoke?: (() => void) | undefined }) {
  const t = useLabT(); const push = useLabToast(); const ref = useRef<HTMLDivElement>(null)
  const [done, setDone] = useState<null | { d: 'allow' | 'deny'; scope: ApprovalScope }>(null)
  const L = (k: ApprovalScope | 'allow' | 'deny') => t(k === 'session' && jobScoped ? 'approvalJob' : APPROVAL_KEYS[k])
  const self = actor.kind !== 'human' && approver === actor.name
  const line = consequence ?? why
  const lasting = repeatable || similar !== undefined
  // The permanent choice is a button of its own; the menu keeps the choices that end.
  const always = lasting && scopes.includes('always')
  const menu = scopes.filter(scope => scope !== 'always')
  const decide = (d: 'allow' | 'deny', scope: ApprovalScope = 'once') => { if ((d === 'allow' && self) || lock) return; setDone({ d, scope }); onDecide?.({ decision: d, scope }) }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (isComposingKey(e) || e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (done || (!globalKeys && !ref.current?.contains(e.target as Node)) || (target !== null && (target.isContentEditable || target.closest('input,textarea,select,[contenteditable],[role="menu"],[role="listbox"]') !== null))) return
      if (globalKeys && ref.current !== null && isBehindModal(ref.current)) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === 'Enter') { e.preventDefault(); decide('allow') }
      else if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); decide('deny') }
    }
    document.addEventListener('keydown', key); return () =>{  document.removeEventListener('keydown', key) }
  })
  if (done && !fold) return null
  if (done) return (
    <div className={css.apv} data-s="resolved"><div className={css.apvFold}>
      <I icon={done.d === 'allow' ? Check : ShieldAlert} size={14} />
      <span className={cx(css.grow, css.trunc)}>{done.d === 'allow' ? (lasting && done.scope !== 'once' ? t('allowedByFor', { who: approver, scope: L(done.scope).toLowerCase(), title }) : t('allowedBy', { who: approver, title })) : t('deniedBy', { who: approver, title })}</span>
      <Button size="xs" variant="ghost" icon={<Undo2 size={14} strokeWidth={1.5} />} onClick={() => { setDone(null); onRevoke?.(); push({ v: 'info', title: done.d === 'allow' ? t('allowanceRevoked') : t('denialWithdrawn') }) }}>{done.d === 'allow' && done.scope !== 'once' ? t('revoke') : t('undo')}</Button>
    </div></div>
  )
  const selfTip = self ? t('selfApproval') : undefined
  return (
    <div ref={ref} className={css.apv} tabIndex={-1} data-risk={risk === 'low' ? undefined : risk} role="group" aria-label={title}>
      <div className={css.apvH}><span className={css.tile}>{actor.avatar}</span>
        <div className={cx(css.grow, css.col)}><span className={cx(css.tUi, css.c1)}>{title}</span>{line && <span className={cx(css.tCaption, css.c3)}>{line}</span>}</div>
        <Badge v={risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : undefined}>{risk === 'high' ? t('riskHigh') : risk === 'medium' ? t('riskMedium') : t('riskLow')}</Badge></div>
      {rows && rows.length > 0 && <div className={css.apvKv}>{rows.map(([k, v]) => <span key={k} style={{ display: 'contents' }}><span className={css.c3}>{k}</span><span className={css.c1}>{v}</span></span>)}</div>}
      {preview && <div className={css.apvPre}>{preview}</div>}
      {lock ? <div className={css.apvF}><Lock size={16} strokeWidth={1.5} /><div className={cx(css.col, css.grow)}><span className={cx(css.tUi, css.c1)}>{lock.title}</span><span className={cx(css.tUiReg, css.c2)}>{lock.body}</span></div></div> :
        <div className={css.apvF}>
          <Button size="sm" variant="ghost" onClick={() =>{  decide('deny') }}><span className={css.kbd}>{t('kbdDeny')}</span>{L('deny')}</Button>
          {always && <Button size="sm" variant="secondary" disabled={self} title={selfTip} onClick={() =>{  decide('allow', 'always') }}>{t('allowAlways')}</Button>}
          <span className={css.apvSplit}>
            <Button size="sm" variant="primary" disabled={self} title={selfTip} onClick={() =>{  decide('allow') }}><span className={cx(css.kbd, css.kbdPrimary)}>{keyHint('⌘↵')}</span>{lasting ? t('allowOnce') : L('allow')}</Button>
            {lasting && menu.length > 0 && <Dropdown align="start" width={200} label={t('howLong')} trigger={p => <Button ref={p.ref} size="sm" variant="primary" disabled={self} aria-label={t('howLong')} aria-haspopup="menu" aria-expanded={p['aria-expanded']} onClick={p.onClick}><ChevronDown size={14} /></Button>}>
              {close => menu.map(sc => <button key={sc} type="button" role="menuitem" tabIndex={-1} className={css.menuItem} onClick={() => { close(); decide('allow', sc) }}>{t(sc === 'once' ? 'allowOnce' : sc === 'session' ? jobScoped ? 'allowJob' : 'allowSession' : 'allowHour')}</button>)}
            </Dropdown>}
          </span>
        </div>}
      {!lock && similar !== undefined && <div className={css.apvSimilar}>{t('similarLine', { what: similar })}</div>}
    </div>
  )
}

/** Slim banner under the top bar that points at an approval waiting in the Inbox (pages never show full approval cards inline). Opens the same Inbox item. */
export function ApprovalBanner({ actor, text, itemId }: { actor: Actor; text: string; itemId?: string | undefined }) {
  const t = useLabT()
  return <a className={css.apvBanner} href={`#/inbox${itemId ? `/${itemId}` : ''}`}>{actor.avatar}<span className={cx(css.grow, css.trunc)}>{text}</span><span className={cx(css.c3, css.tCaption)}>{t('decideInInbox')}</span></a>
}

/**
 * One-line record of an agent action that policy allowed without asking: actor, text, decision source and Undo. The same notice is used on pages and in toasts-in-place, so agent-done wording is identical everywhere.
 * @param actor Agent that acted. @param text What it did. @param source Decision source, default "Allowed by workspace policy". @param onUndo Called after Undo; the row disappears.
 */
export function AgentDone({ actor, text, source, onUndo }: { actor: Actor; text: string; source?: string | undefined; onUndo?: (() => void) | undefined }) {
  const t = useLabT(); const [gone, setGone] = useState(false)
  if (gone) return null
  return <div className={css.agdone} role="status">{actor.avatar}<span className={cx(css.grow, css.trunc)}>{text}<span className={css.c3}> · {source ?? t('allowedByWorkspacePolicy')}</span></span><Button size="xs" variant="ghost" icon={<Undo2 size={14} strokeWidth={1.5} />} onClick={() => { setGone(true); onUndo?.() }}>{t('undo')}</Button></div>
}
