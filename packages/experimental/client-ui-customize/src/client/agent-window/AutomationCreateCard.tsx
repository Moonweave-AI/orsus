/**
 * Keyed `tool.call.toolview` card for `automation_create`: always reflects the rule's present state from the workspace
 * store, draws its 3-part trigger -> condition/source -> action flow, and offers Turn on/off (with standing approval
 * for external steps), Try once (dry run), Change, and Delete.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/AutomationCreateCard
 */
import { Fragment, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowRight, ListFilter, Ellipsis, Trash2, Zap } from 'lucide-react'
import {
  AppMark, Button, ConfirmDialog, IconButton, Menu, TextShimmer,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ToolCallOwnerProps } from '@moonweaveai/orsus-client-ui-tool/client'
import { openEditor } from '../automations/index.ts'
import { actionSpecOf, conditionsOf, triggerSpecOf, type Names } from '../automations/model.ts'
import { markOf } from '../automations/summary.tsx'
import { useOutcomeNotice } from '../outcome-notice.ts'
import { StandingApprovalDialog } from './Dialogs.tsx'
import { AgentWindowNoticeToast } from './TabFrame.tsx'
import {
  canEditRule,
  connectionsOfDirectory,
  deriveAutomationCardModel,
  formatDryRunResult,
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
    return <AppMark name={part.appName ?? part.text} mark={part.appMark} size={16} />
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
  const { notice, setNotice, report, run } = useOutcomeNotice(customizeT)
  const [busy, setBusy] = useState<'toggle' | 'try' | 'delete' | null>(null)
  const [approving, setApproving] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [drySummary, setDrySummary] = useState<string | null>(null)

  const card = deriveAutomationCardModel({
    props: toolProps,
    model,
    directory: apps.data,
    t,
    customizeT,
  })
  const connections = connectionsOfDirectory(apps.data)
  const agents = model.agents.map(item => ({ id: item.id, name: item.name }))
  const names: Names = { t: customizeT, connections, agents }

  const liveRule = card.liveRule
  const editable = liveRule !== undefined
    ? canEditRule(liveRule, model)
    : model.viewer !== true
  const canMutate = editable && model.online && liveRule !== undefined && busy === null

  const stateTone = card.phase === 'error'
    ? 'danger'
    : card.phase === 'ready' && card.running
      ? 'success'
      : 'neutral'
  const stateLabel = card.phase === 'setting-up'
    ? t('card.state.settingUp')
    : card.phase === 'stopped'
      ? t('card.state.stopped')
      : card.phase === 'error'
        ? t('card.state.failed')
        : card.phase === 'deleted'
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

  const handleTryOnce = (): void => {
    const id = liveRule?.id ?? card.ruleId
    if (id === undefined || id === '') return
    setBusy('try')
    void bridge.commands.testAutomation(id).then((outcome) => {
      if (outcome.ok) {
        setDrySummary(formatDryRunResult(customizeT, outcome.value))
      } else {
        report(outcome, '')
      }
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
    <div className={css.chatCard} data-tool="automation_create" data-phase={card.phase}>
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
          {card.phase === 'setting-up' ? (
            <TextShimmer active>{stateLabel}</TextShimmer>
          ) : (
            <span className={css.statePill}>
              <span className={css.dot} data-tone={stateTone} aria-hidden="true" />
              <span>{stateLabel}</span>
            </span>
          )}
          {card.phase === 'ready' && !card.running && card.outsideCount > 0 && (
            <span>{t('card.asksOnce')}</span>
          )}
        </div>
      </div>

      <div className={css.flowRow}>
        {card.flow.map((part, index) => (
          <Fragment key={`${part.kind}:${String(index)}`}>
            {index > 0 && <ArrowRight size={12} className={css.flowArrow} aria-hidden="true" />}
            <span className={css.flowPill} title={part.text}>
              <FlowGlyph part={part} />
              <span className={css.flowText}>{part.text}</span>
            </span>
          </Fragment>
        ))}
      </div>

      {card.phase === 'error' && card.errorText !== undefined && (
        <div className={`${css.banner} ${css.bannerDanger}`} role="alert">{card.errorText}</div>
      )}

      {drySummary !== null && card.phase === 'ready' && (
        <p className={css.dryNotice} role="status">{drySummary}</p>
      )}

      {card.phase === 'ready' && (
        <div className={css.chatFoot}>
          <Button
            size="xs"
            variant={card.running ? 'secondary' : 'primary'}
            disabled={!canMutate}
            onClick={handleToggle}
          >
            {card.running ? t('card.turnOff') : t('card.turnOn')}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={!model.online || busy !== null || (liveRule === undefined && card.ruleId === undefined)}
            onClick={handleTryOnce}
          >
            {busy === 'try' ? t('card.trying') : t('card.tryOnce')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={model.viewer === true && liveRule === undefined}
            onClick={handleOpenChange}
          >
            {t('card.change')}
          </Button>
          <span className={css.chatSpacer} />
          <Menu
            open={menuOpen}
            portal
            autoFocus
            align="end"
            onClose={() => { setMenuOpen(false) }}
            items={[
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
              if (id === 'delete') setConfirmDelete(true)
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
