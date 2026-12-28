/** Says when a rule's agent will ask before acting, and offers to let this rule run under "Approve for me" after a confirmation. */
import { useState, type ReactNode } from 'react'
import { Button, ConfirmDialog } from '@moonweaveai/orsus-client-ui-primitives'
import type { AutomationDraft, AutomationItem } from '../controller.ts'
import type { CustomizeT } from '../locales.ts'
import css from '../Automations.module.css'

/**
 * The stored rule with every agent step under "Approve for me".
 * @param item - stored rule.
 * @returns the draft that saves it.
 */
export function aloneDraft(item: AutomationItem): AutomationDraft {
  return {
    kind: item.kind, title: item.title, owner: item.owner, cadence: item.cadence, overlap: item.overlap, notify: item.notify,
    ...(item.project === undefined ? {} : { project: item.project }),
    ...(item.instruction === undefined ? {} : { instruction: item.instruction }),
    ...(item.triggerSpec === undefined ? {} : { triggerSpec: item.triggerSpec }),
    ...(item.conditions === undefined ? {} : { conditions: item.conditions }),
    actions: (item.actions ?? []).map(action => action['kind'] === 'ask-resident' ? { ...action, permission: 'auto' } : action),
  }
}

/**
 * Render the notice. A limit of the agent itself is only said, since the rule cannot lift it.
 * @param props - copy, what holds the rule, the agent's name, and the confirmed change.
 * @returns the notice.
 */
export function HoldsNotice({ t, holds, agent, onAllow }: {
  readonly t: CustomizeT
  readonly holds: 'rule' | 'agent'
  readonly agent: string
  /** Absent where the viewer may not change the rule. */
  readonly onAllow?: (() => void) | undefined
}): ReactNode {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className={css.notice} role="status">
      <span className={css.grow}>{t(`au.holds.${holds}`, { agent })}</span>
      {holds === 'rule' && onAllow !== undefined && (
        <Button variant="secondary" size="sm" onClick={() => { setConfirming(true) }}>{t('au.holds.allow')}</Button>
      )}
      {confirming && (
        <ConfirmDialog
          title={t('au.holds.confirmTitle')}
          confirmLabel={t('au.holds.allow')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onConfirm={() => { setConfirming(false); onAllow?.() }}
          onClose={() => { setConfirming(false) }}
        >
          <p>{t('au.holds.confirmBody', { agent })}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
