/**
 * Modal dialogs shared by agent-window surfaces: standing approval for external automation steps, template picker,
 * and confirmation for granting full Session access.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/Dialogs
 */
import type { ReactNode } from 'react'
import { Button, ConfirmDialog, Dialog } from '@moonweaveai/orsus-client-ui-primitives'
import { ApprovalList } from '../automations/fields.tsx'
import type { AutomationConnection } from '../automations/apps.ts'
import { draftOf, type Names, type RuleForm } from '../automations/model.ts'
import type { RuleDraft } from '../automations/open.ts'
import { TEMPLATES, exampleKey, formOfTemplate } from '../automations/templates.ts'
import type { CustomizeT } from '../locales.ts'
import type { AgentWindowT } from './locales.ts'
import css from './agent-window.module.css'

/**
 * Standing-approval modal shown before turning on a rule that performs steps outside Orsus.
 * @param props - rule form, rule availability flag, naming context, translators, and confirm/close callbacks.
 * @returns the approval dialog.
 */
export function StandingApprovalDialog({
  form,
  names,
  ruleExists,
  busy,
  t,
  onConfirm,
  onClose,
}: {
  readonly form: RuleForm
  readonly names: Names
  readonly ruleExists: boolean
  readonly busy: boolean
  readonly t: AgentWindowT
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <Dialog
      title={t('approve.title')}
      description={t('approve.lead')}
      size="sm"
      closeLabel={t('close')}
      onClose={onClose}
      {...(ruleExists && !busy ? { onSubmit: onConfirm } : {})}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} data-autofocus>{t('cancel')}</Button>
          <Button variant="primary" disabled={!ruleExists || busy} onClick={onConfirm}>
            {t('approve.confirm')}
          </Button>
        </>
      )}
    >
      {ruleExists
        ? <ApprovalList form={form} names={names} />
        : <p className={css.bannerDanger} role="status">{t('au.ruleGone')}</p>}
    </Dialog>
  )
}

/**
 * Dialog offering example templates that pre-fill a {@link RuleDraft} and open the Automations rule editor.
 * @param props - translators, default agent id, connected accounts, pick callback, and close callback.
 * @returns the template picker dialog.
 */
export function TemplatePickerDialog({
  t,
  customizeT,
  agentId,
  connections,
  onPick,
  onClose,
}: {
  readonly t: AgentWindowT
  readonly customizeT: CustomizeT
  readonly agentId: string | undefined
  readonly connections: readonly AutomationConnection[]
  readonly onPick: (draft: RuleDraft) => void
  readonly onClose: () => void
}): ReactNode {
  const handleSelect = (template: (typeof TEMPLATES)[number]): void => {
    const form = formOfTemplate(template, customizeT, agentId ?? '', connections)
    const built = draftOf(form, undefined, connections)
    onPick({
      title: built.title,
      ...(built.triggerSpec === undefined ? {} : { triggerSpec: built.triggerSpec }),
      ...(built.conditions === undefined ? {} : { conditions: built.conditions }),
      ...(built.actions === undefined ? {} : { actions: built.actions }),
    })
  }

  return (
    <Dialog
      title={t('tpl.title')}
      description={t('tpl.desc')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      footer={<Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>}
    >
      <div className={css.templateGrid}>
        {TEMPLATES.map(template => (
          <button
            key={template.id}
            type="button"
            className={css.templateCard}
            onClick={() => { handleSelect(template) }}
          >
            <span className={css.templateTitle}>{customizeT(exampleKey(template.id))}</span>
            <span className={css.templateDesc}>{customizeT(exampleKey(template.id, '.body'))}</span>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

/**
 * Confirmation dialog shown before switching a Session's approval stance to full access.
 * @param props - agent name, translator, confirm callback, and close callback.
 * @returns the confirmation dialog.
 */
export function FullAccessDialog({
  agentName,
  t,
  onConfirm,
  onClose,
}: {
  readonly agentName: string
  readonly t: AgentWindowT
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <ConfirmDialog
      title={t('cu.fullConfirm.title')}
      confirmLabel={t('cu.fullConfirm.action')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      danger
      onConfirm={onConfirm}
      onClose={onClose}
    >
      <p>{t('cu.fullConfirm.body', { agent: agentName })}</p>
    </ConfirmDialog>
  )
}
