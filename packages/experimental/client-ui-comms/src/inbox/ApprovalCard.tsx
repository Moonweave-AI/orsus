import { useEffect, useRef, type ReactNode } from 'react'
import { ApprovalCardView, approvalCardOf } from '@moonweaveai/orsus-client-ui-approval/client'
import { EntityRichText, lab, IconChevronDownOutlineRegular, IconShieldOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import { RISK_TONE, riskLabel, riskOf, scopeLabel, scopesOf, type AllowScope, type InboxTranslate } from './model.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import css from './Inbox.module.css'

/** Props of {@link ApprovalCard}. */
export interface ApprovalCardProps {
  /** The open approval. */
  readonly item: InboxEntity
  /** The agent that asked, when the person is cached. */
  readonly agent: PersonEntity | undefined
  readonly t: InboxTranslate
  /** True while a decision is in flight; buttons are inert. */
  readonly busy: boolean
  /** Whether this card binds document-level Cmd/Ctrl+Enter and D shortcuts (default true). */
  readonly globalKeys?: boolean | undefined
  /** Allow with the chosen scope. */
  readonly onAllow: (scope: AllowScope) => void
  /** Deny the request. */
  readonly onDeny: () => void
  /** Cards of sensitive calls, each with its complete arguments; absent, the raw arguments show. */
  readonly cards?: ApprovalCards | undefined
}

/** Whether a key event comes from a field the member is typing in. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest('input,textarea,select,[contenteditable]') !== null)
}

/**
 * The approval card: who asks, what it causes, the tool call, and 1-click decision actions:
 * Allow (this session) (with scope menu for repeatable calls), Always allow, and Deny.
 * @param props - item, agent, state, and decision callbacks.
 * @returns the card.
 */
export function ApprovalCard({ item, agent, t, busy, globalKeys = true, onAllow, onDeny, cards }: ApprovalCardProps) {
  const defaultScope: AllowScope = item.repeatable ? 'session' : 'once'
  const risk = riskOf(item)
  const live = useRef({ defaultScope, busy, globalKeys, onAllow, onDeny })
  live.current = { defaultScope, busy, globalKeys, onAllow, onDeny }
  useEffect(() => {
    if (!globalKeys) return
    const onKey = (event: KeyboardEvent): void => {
      if (live.current.busy || isTyping(event.target)) return
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        live.current.onAllow(live.current.defaultScope)
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        live.current.onDeny()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [globalKeys])
  const rows: [string, ReactNode][] = []
  if (item.capability !== undefined) rows.push([t('capability'), <span key="cap" className={css.mono}>{item.capability}</span>])
  if (item.toolCall !== undefined) rows.push([t('tool'), <span key="tool" className={css.mono}>{item.toolCall.toolName}</span>])
  if (item.risk?.note !== undefined && item.risk.note !== '') rows.push([t('riskNote'), item.risk.note])
  const scopes = scopesOf(item)
  const call = item.toolCall
  const card = cards === undefined || call === undefined
    ? undefined
    : approvalCardOf(call.toolName, call.arguments, { generic: call.freshApproval === true })
  const takeover = cards?.onOpenTakeover
  return (
    <div className={css.apv} data-risk={risk === 'low' ? undefined : risk} role="group" aria-label={item.title}>
      <div className={css.apvHead}>
        <span className={css.tile}>
          {agent === undefined ? <IconShieldOutlineRegular size={16} /> : <lab.PersonAvatar id={agent.id} kind="agent" name={agent.name} size={24} />}
        </span>
        <div className={css.apvTitle}>
          <span className={css.strong}>{item.title}</span>
          {item.consequence !== undefined && <span className={css.caption}><EntityRichText text={item.consequence} /></span>}
        </div>
        {risk !== undefined && <lab.Badge v={RISK_TONE[risk]}>{riskLabel(risk, t)}</lab.Badge>}
      </div>
      {rows.length > 0 && (
        <dl className={css.apvKv}>
          {rows.map(([key, value]) => <div key={key} className={css.apvRow}><dt>{key}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
      {cards !== undefined && card !== undefined && (
        <div className={css.apvPre}>
          <ApprovalCardView card={card} t={cards.t}
            onOpenTakeover={takeover === undefined ? undefined : () => { takeover(item) }} />
        </div>
      )}
      {card === undefined && item.toolCall?.arguments !== undefined && (
        <div className={css.apvPre}><lab.CommandPreview>{item.toolCall.arguments}</lab.CommandPreview></div>
      )}
      <div className={css.apvFoot}>
        <span className={css.apvSplit}>
          <lab.Button size="sm" v="primary" kbd="⌘↵" {...(busy ? { s: 'disabled' as const } : {})}
            onClick={() => { onAllow(defaultScope) }}>
            {item.repeatable ? t('allowSession') : t('allow')}
          </lab.Button>
          {item.repeatable && (
            <lab.Dropdown
              align="start"
              width={212}
              label={t('howLong')}
              trigger={p => (
                <lab.Button
                  ref={p.ref}
                  size="sm"
                  v="primary"
                  aria-label={t('howLong')}
                  aria-haspopup="menu"
                  aria-expanded={p['aria-expanded']}
                  {...(busy ? { s: 'disabled' as const } : {})}
                  onClick={p.onClick}
                >
                  <IconChevronDownOutlineRegular size={14} />
                </lab.Button>
              )}
            >
              {close => scopes.map(sc => (
                <button
                  key={sc}
                  type="button"
                  role="menuitem"
                  className={css.menuItem}
                  onClick={() => { close(); onAllow(sc) }}
                >
                  {scopeLabel(sc, t)}
                </button>
              ))}
            </lab.Dropdown>
          )}
        </span>
        {item.repeatable && (
          <lab.Button size="sm" v="secondary" {...(busy ? { s: 'disabled' as const } : {})}
            onClick={() => { onAllow('always') }}>
            {t('alwaysAllow')}
          </lab.Button>
        )}
        <span className={css.grow} />
        <lab.Button size="sm" v="ghost" kbd="D" {...(busy ? { s: 'disabled' as const } : {})}
          onClick={onDeny}>{t('deny')}</lab.Button>
      </div>
    </div>
  )
}
