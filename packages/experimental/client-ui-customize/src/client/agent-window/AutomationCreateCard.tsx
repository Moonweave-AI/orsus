/**
 * Keyed `tool.call.toolview` card for `automation_create`: always reflects the rule's present state from the workspace
 * store, draws its trigger, condition and action flow, and offers Turn on/off (with standing approval
 * for external steps), with Change and Delete in its menu.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/AutomationCreateCard
 */
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowRight, ListFilter, Ellipsis, Trash2, Zap } from 'lucide-react'
import { ErrorBar,
  Button, ConfirmDialog, IconButton, Menu, TextShimmer,
} from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import type { ToolCallOwnerProps } from '@moonweaveai/orsus-client-ui-tool/client'
import { openEditor } from '../automations/index.ts'
import { HoldsNotice, aloneDraft } from '../automations/HoldsNotice.tsx'
import { actionSpecOf, conditionsOf, triggerSpecOf, type Names } from '../automations/model.ts'
import { markOf } from '../automations/summary.tsx'
import { useOutcomeNotice } from '../outcome-notice.ts'
import { StandingApprovalDialog } from './Dialogs.tsx'
import { AgentWindowNoticeToast } from './TabFrame.tsx'
import {
  canEditRule,
  connectionsOfDirectory,
  deriveAutomationCardModel,
  type FlowPart,
} from './model.ts'
import type { AgentWindowBridge } from './services.ts'
import css from './agent-window.module.css'

/** Props passed to {@link AutomationCreateCardView}. */
export interface AutomationCreateCardViewProps {
  readonly toolProps: ToolCallOwnerProps
  readonly bridge: AgentWindowBridge
}

function FlowGlyph({ part }: { readonly part: FlowPart }): ReactNode {
  if (part.appMark !== undefined || part.appName !== undefined) {
    return <BrandAppMark name={part.appName ?? part.text} mark={part.appMark} size={16} />
  }
  if (part.kind === 'trigger' && part.triggerType !== undefined) {
    const [Icon] = markOf(part.triggerType)
    return <Icon size={14} aria-hidden="true" />
  }
  if (part.kind === 'condition') {
    return <ListFilter size={14} aria-hidden="true" />
  }
  return <Zap size={14} aria-hidden="true" />
}

/**
 * Render the interactive `automation_create` tool card in a Session conversation.
 * @param props - tool call phase data and the agent-window service bridge.
 * @returns the chat card element.
 */
export function AutomationCreateCardView({
  toolProps,
  bridge,
}: AutomationCreateCardViewProps): ReactNode {
  const { t, customizeT } = bridge
  const model = useSyncExternalStore(
    bridge.customizeSource.subscribe,
    bridge.customizeSource.getSnapshot,
    bridge.customizeSource.getSnapshot,
  )
  const apps = useSyncExternalStore(
    bridge.appsSource.subscribe,
    bridge.appsSource.getSnapshot,
    bridge.appsSource.getSnapshot,
  )
  const { notice, setNotice, run } = useOutcomeNotice(customizeT)
  const [busy, setBusy] = useState<'toggle' | 'delete' | null>(null)
  const [approving, setApproving] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const card = deriveAutomationCardModel({
    props: toolProps,
    model,
    directory: apps.data,
    t,
    customizeT,
  })
  // A rule created by this call can be missing from a list read before it: only a rule seen once, or still
  // missing after a fresh read, is shown as deleted.
  const seen = useRef(false)
  const [confirmedGone, setConfirmedGone] = useState(false)
  if (card.liveRule !== undefined) seen.current = true
  const unsure = card.phase === 'deleted' && !seen.current && !confirmedGone
  const commands = bridge.commands
  useEffect(() => {
    if (unsure) void commands.refreshRules().then(() => { setConfirmedGone(true) })
  }, [unsure, commands])
  const phase = unsure ? 'setting-up' : card.phase
  const connections = connectionsOfDirectory(apps.data)
  const agents = model.agents.map(item => ({ id: item.id, name: item.name }))
  const names: Names = { t: customizeT, connections, agents }

  const liveRule = card.liveRule
  const instruction = card.form.actions.find(action => action.kind === 'ask-resident')?.instruction
  const editable = liveRule !== undefined
    ? canEditRule(liveRule, model)
    : model.viewer !== true
  const canMutate = editable && model.online && liveRule !== undefined && busy === null

  const stateTone = phase === 'error'
    ? 'danger'
    : phase === 'ready' && card.running
      ? 'success'
      : 'neutral'
  const stateLabel = phase === 'setting-up'
    ? t('card.state.settingUp')
    : phase === 'stopped'
      ? t('card.state.stopped')
      : phase === 'error'
        ? t('card.state.failed')
        : phase === 'deleted'
          ? t('card.state.deleted')
          : card.running
            ? t('card.state.running')
            : card.hasRunBefore
              ? t('card.state.paused')
              : t('card.state.notRunningYet')

  const handleOpenChange = (): void => {
    if (liveRule !== undefined) {
      openEditor(liveRule)
      bridge.openAutomationsPanel()
      return
    }
    const spec = triggerSpecOf(card.form.trigger)
    openEditor({
      title: card.title,
      ...(spec === undefined ? {} : { triggerSpec: spec }),
      ...(card.form.conditions.length === 0
        ? {}
        : { conditions: conditionsOf(card.form.conditions, card.form.trigger.type) }),
      actions: card.form.actions.map(actionSpecOf),
    })
    bridge.openAutomationsPanel()
  }

  const handleToggle = (): void => {
    if (liveRule === undefined) return
    if (!card.running && card.outsideCount > 0) {
      setApproving(true)
      return
    }
    setBusy('toggle')
    void run(
      bridge.setRuleActive(liveRule, !card.running),
      !card.running ? t('au.turnedOn') : t('au.turnedOff'),
    ).finally(() => {
      setBusy(null)
    })
  }

  const handleConfirmApprove = (): void => {
    if (liveRule === undefined) {
      setApproving(false)
      return
    }
    setBusy('toggle')
    void run(bridge.setRuleActive(liveRule, true, true), t('au.turnedOn')).then((outcome) => {
      if (outcome.ok) setApproving(false)
    }).finally(() => {
      setBusy(null)
    })
  }

  const handleConfirmDelete = (): void => {
    setConfirmDelete(false)
    if (liveRule === undefined) return
    setBusy('delete')
    void run(
      bridge.commands.deleteAutomationItem(liveRule.kind, liveRule.id),
      t('au.deleted'),
    ).finally(() => {
      setBusy(null)
    })
  }

  return (
    <div className={css.chatCard} data-tool="automation_create" data-phase={phase}>
      <div className={css.chatHead}>
        <div className={css.chatTitleWrap}>
          <span className={css.chatGlyph} aria-hidden="true"><Zap size={16} /></span>
          {liveRule !== undefined ? (
            <button type="button" className={`${css.ruleOpen} ${css.chatTitle}`} onClick={handleOpenChange}>
              {card.title}
            </button>
          ) : (
            <span className={css.chatTitle}>{card.title}</span>
          )}
        </div>
        <div className={css.chatStatusRow}>
          {phase === 'setting-up' ? (
            <TextShimmer active>{stateLabel}</TextShimmer>
          ) : (
            <span className={css.statePill}>
              <span className={css.dot} data-tone={stateTone} aria-hidden="true" />
              <span>{stateLabel}</span>
            </span>
          )}
        </div>
      </div>

      {phase !== 'setting-up' && <div className={css.flowRow}>
        {card.flow.map((part, index) => (
          <Fragment key={`${part.kind}:${String(index)}`}>
            {index > 0 && <ArrowRight size={12} className={css.flowArrow} aria-hidden="true" />}
            <span className={css.flowPill} title={part.text}>
              <FlowGlyph part={part} />
              <span className={css.flowText}>{part.text}</span>
            </span>
          </Fragment>
        ))}
      </div>}

      {phase === 'ready' && instruction !== undefined && <p className={css.dryNotice}>{instruction}</p>}

      {phase === 'ready' && liveRule?.holds !== undefined && (
        <HoldsNotice
          t={customizeT}
          holds={liveRule.holds}
          agent={agents.find(agent => agent.id === liveRule.actions?.find(action => action['kind'] === 'ask-resident')?.['resident'])?.name
            ?? t('card.theAgent')}
          onAllow={canMutate ? () => {
            void run(bridge.commands.saveAutomation(aloneDraft(liveRule), liveRule), customizeT('automationSaved'))
          } : undefined}
        />
      )}

      {phase === 'error' && card.errorText !== undefined && (
        <ErrorBar>{card.errorText}</ErrorBar>
      )}

      {phase === 'ready' && (
        <div className={css.chatFoot}>
          <Button
            size="xs"
            variant={card.running ? 'secondary' : 'primary'}
            disabled={!canMutate}
            onClick={handleToggle}
          >
            {card.running ? t('card.turnOff') : t('card.turnOn')}
          </Button>
          <span className={css.chatSpacer} />
          <Menu
            open={menuOpen}
            portal
            autoFocus
            align="end"
            onClose={() => { setMenuOpen(false) }}
            items={[
              { id: 'change', label: t('card.change'), disabled: model.viewer === true && liveRule === undefined },
              {
                id: 'delete',
                label: t('card.delete'),
                icon: <Trash2 size={14} />,
                danger: true,
                disabled: !canMutate,
              },
            ]}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'change') handleOpenChange()
              else if (id === 'delete') setConfirmDelete(true)
            }}
            anchor={(
              <IconButton
                icon={Ellipsis}
                size="xs"
                label={t('card.more', { name: card.title })}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => { setMenuOpen(prev => !prev) }}
              />
            )}
          />
        </div>
      )}

      {approving && (
        <StandingApprovalDialog
          form={card.form}
          names={names}
          ruleExists={liveRule !== undefined}
          busy={busy === 'toggle'}
          t={t}
          onConfirm={handleConfirmApprove}
          onClose={() => { setApproving(false) }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={t('card.deleteTitle', { name: card.title })}
          confirmLabel={t('card.delete')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          danger
          onConfirm={handleConfirmDelete}
          onClose={() => { setConfirmDelete(false) }}
        >
          <p>{t('card.deleteBody')}</p>
        </ConfirmDialog>
      )}

      <AgentWindowNoticeToast notice={notice} onClear={() => { setNotice(null) }} />
    </div>
  )
}
