/**
 * ApprovalPanel (P29): takes over the composer while the agent waits. Action, target, reason, what will happen,
 * risk, scope (once / 1 hour / always) and Deny / Allow with keys. Resolved requests collapse to {@link ApprovalLine}.
 * Lands in `ui-approval`; the decision goes through the interaction approval path.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, IconCheck, IconClose, IconShield, Kbd, Segmented } from '../../ds/index.ts'
import { Tile } from '../ui-conversation/Tile.tsx'
import { IconTerminal } from '../ui-conversation/icons.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import type { ApprovalReq, Scope } from '../../store/domains/conversation.ts'
import type { Text } from '../../store/types.ts'
import css from './approval.module.css'

export function ApprovalPanel({ req, agent, onDecide, count = 1, index = 1 }: { req: ApprovalReq; agent: string; onDecide: (ok: boolean, scope: Scope) => void; count?: number; index?: number }) {
  const t = useT(); const lang = useLang()
  const scopes = req.scopes ?? (['once', 'hour', 'always'] as const).map((v) => ({ value: v as string, label: t('conv.approval.scope.' + v) as Text }))
  const [scope, setScope] = useState<Scope>(scopes[0]?.value ?? 'once')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); onDecide(false, scope) }
      else if (e.key === 'Enter' && !(el instanceof HTMLButtonElement)) { e.preventDefault(); onDecide(true, scope) }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onDecide, scope])
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className={css.panel} role="alertdialog" aria-labelledby="ap-title" tabIndex={-1} ref={ref} data-risk={req.risk}>
      <div className={css.top}>
        <span className={css.needs}><i />{t('conv.approval.needs')}</span>
        {count > 1 && <span className={css.hint}>{t('conv.approval.of', { i: index, n: count })}</span>}
        <span className={css.spacer} />
        <span className={css.risk} data-risk={req.risk}><IconShield size={12} />{t('conv.approval.risk.' + req.risk)}</span>
      </div>
      <div className={css.headRow}>
        <Tile hue={req.risk === 'risky' ? 'amber' : 'emerald'} size={40}>{req.command ? <IconTerminal size={20} /> : <IconShield size={20} />}</Tile>
        <div className={css.headText}>
          <h3 className={css.title} id="ap-title">{t('conv.approval.title', { agent })} <b>{loc(req.action, lang)}</b></h3>
          <span className={css.target}>{req.target}</span>
        </div>
      </div>
      <p className={css.reason}>{loc(req.reason, lang)}</p>
      {req.command && <pre className={css.cmd}><span>$</span> {req.command}</pre>}
      <div className={css.effectsCard}>
        <p className={css.label}>{t('conv.approval.effects', { n: req.effects.length })}</p>
        <ul className={css.effects}>{req.effects.map((e, i) => <li key={i}>{loc(e, lang)}</li>)}</ul>
      </div>
      {scopes.length > 0 && (
        <div className={css.scopeRow}>
          <span>{t(req.scopes ? 'conv.approval.scopeOf' : 'conv.approval.scope')}</span>
          <Segmented<Scope> label={t('conv.approval.scope')} value={scope} onChange={setScope} options={scopes.map((s) => ({ value: s.value, label: loc(s.label, lang) }))} />
          {scope === 'always' && !req.scopes && <span className={css.alwaysHint}>{t('conv.approval.alwaysHint')}</span>}
        </div>
      )}
      {req.budget && <div className={css.budget}><span>{t('conv.approval.budget')}</span><b>{loc(req.budget, lang)}</b></div>}
      <div className={css.actions}>
        <Button variant="ghost" size="lg" icon={<IconClose size={16} />} onClick={() => { onDecide(false, scope) }}>{t('conv.approval.deny')}<Kbd>Esc</Kbd></Button>
        <Button variant="primary" size="lg" icon={<IconCheck size={16} />} onClick={() => { onDecide(true, scope) }}>{t('conv.approval.allow')}<Kbd>↵</Kbd></Button>
      </div>
    </div>
  )
}

/** One-line record of a decided request (also the "waiting" placeholder in the transcript). */
export function ApprovalLine({ req, agent }: { req: ApprovalReq; agent: string }) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  if (req.state === 'pending') return <div className={css.waiting} role="status"><i />{t('conv.approval.waiting', { action: loc(req.action, lang) })}</div>
  const ok = req.state === 'approved' || req.state === 'auto'
  const scopeText = req.scope && ok ? (req.scopes ? loc(req.scopes.find((x) => x.value === req.scope)?.label, lang) : t('conv.approval.scope.' + req.scope)) : ''
  return (
    <div className={css.done} role="status">
      <span className={ok ? css.ok : css.no}>{ok ? <IconCheck size={11} /> : <IconClose size={11} />}</span>
      <span><b>{agent}</b> · {loc(req.action, lang)} · {t('conv.approval.state.' + req.state)}{scopeText ? ` · ${scopeText}` : ''}{req.decidedAt ? ` · ${f.date(req.decidedAt, 'time')}` : ''}</span>
      {req.command && <code>{req.command}</code>}
    </div>
  )
}
