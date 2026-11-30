import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Avatar, lab, IconShieldOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import { RISK_TONE, riskLabel, riskOf, scopeLabel, scopesOf, type AllowScope, type InboxTranslate } from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link ApprovalCard}. */
export interface ApprovalCardProps {
  /** The open approval. */
  readonly item: InboxEntity
  /** The agent that asked, when the person is cached. */
  readonly agent: PersonEntity | undefined
  readonly t: InboxTranslate
  /** True while a decision is in flight; both buttons are inert. */
  readonly busy: boolean
  /** Allow with the chosen scope. */
  readonly onAllow: (scope: AllowScope) => void
  /** Deny the request. */
  readonly onDeny: () => void
}

/** Whether a key event comes from a field the member is typing in. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('input,textarea,[contenteditable="true"]') !== null
}

/**
 * The approval card: who asks, what it causes, the tool call, and the allow scopes. Allow is Cmd or Ctrl plus Enter and
 * Deny is D while no field has focus. Esc never decides.
 * @param props - item, agent, state, and decision callbacks.
 * @returns the card.
 */
export function ApprovalCard({ item, agent, t, busy, onAllow, onDeny }: ApprovalCardProps) {
  const [scope, setScope] = useState<AllowScope>('once')
  const risk = riskOf(item)
  const live = useRef({ scope, busy, onAllow, onDeny })
  live.current = { scope, busy, onAllow, onDeny }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (live.current.busy || isTyping(event.target)) return
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); live.current.onAllow(live.current.scope) }
      else if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        live.current.onDeny()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [])
  const rows: [string, ReactNode][] = []
  if (item.capability !== undefined) rows.push([t('capability'), <span key="cap" className={css.mono}>{item.capability}</span>])
  if (item.toolCall !== undefined) rows.push([t('tool'), <span key="tool" className={css.mono}>{item.toolCall.toolName}</span>])
  if (item.risk?.note !== undefined && item.risk.note !== '') rows.push([t('riskNote'), item.risk.note])
  return (
    <div className={css.apv} data-risk={risk === 'low' ? undefined : risk} role="group" aria-label={item.title}>
      <div className={css.apvHead}>
        <span className={css.tile}>
          {agent === undefined ? <IconShieldOutlineRegular size={16} /> : <Avatar kind="agent" name={agent.name} size={24} />}
        </span>
        <div className={css.apvTitle}>
          <span className={css.strong}>{item.title}</span>
          {item.consequence !== undefined && <span className={css.caption}>{item.consequence}</span>}
        </div>
        {risk !== undefined && <lab.Badge v={RISK_TONE[risk]}>{riskLabel(risk, t)}</lab.Badge>}
      </div>
      {rows.length > 0 && (
        <dl className={css.apvKv}>
          {rows.map(([key, value]) => <div key={key} className={css.apvRow}><dt>{key}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
      {item.toolCall?.arguments !== undefined && (
        <div className={css.apvPre}><pre className={css.pre}>{item.toolCall.arguments}</pre></div>
      )}
      <div className={css.apvScope}>
        <span className={css.caption}>{t('howLong')}</span>
        <lab.Segmented<AllowScope> aria-label={t('howLong')} value={scope} onChange={setScope}
          items={scopesOf(item).map(id => ({ id, label: scopeLabel(id, t) }))} />
      </div>
      {scope === 'always' && (
        <p className={css.apvNote}>
          {t('alwaysChangesThisAgentS')}
        </p>
      )}
      <div className={css.apvFoot}>
        <lab.Button size="sm" v="primary" kbd="⌘↵" {...(busy ? { s: 'disabled' as const } : {})}
          onClick={() => { onAllow(scope) }}>{t('allow')}</lab.Button>
        <span className={css.grow} />
        <lab.Button size="sm" v="ghost" kbd="D" {...(busy ? { s: 'disabled' as const } : {})}
          onClick={onDeny}>{t('deny')}</lab.Button>
      </div>
    </div>
  )
}
