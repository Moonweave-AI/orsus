/**
 * Right-sidebar "Automations" tab for every agent window: shows rules in this Session and other rules this agent runs,
 * updates live when runs finish, prepares failure investigations in the Session composer, and creates new rules.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/AutomationsTab
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Plus, Zap } from 'lucide-react'
import {
  Button, EmptyState, ErrorState, Menu, Skeleton, Switch,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  SidebarRightGuideEntryOwnerProps, UseSidebarRightTabInfo,
} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { RuleSentence, RunBars, lastRunWords, openEditor, type AutomationItem } from '../automations/index.ts'
import { formOf, outsideActions, type Names } from '../automations/model.ts'
import { useOutcomeNotice } from '../outcome-notice.ts'
import { StandingApprovalDialog, TemplatePickerDialog } from './Dialogs.tsx'
import { AgentWindowGuideEntry, AgentWindowTabFrame, useAgentWindowTab } from './TabFrame.tsx'
import {
  buildFailureInvestigationDraft,
  canEditRule,
  connectionsOfDirectory,
  latestFailedRun,
  partitionWindowAutomations,
} from './model.ts'
import type { AgentWindowBridge } from './services.ts'
import css from './agent-window.module.css'

/** Props passed to {@link AutomationsTabView}. */
export interface AutomationsTabViewProps {
  readonly sessionId: string
  readonly bridge: AgentWindowBridge
  readonly useTabInfo: UseSidebarRightTabInfo
  /** Reference timestamp for deterministic relative-time rendering in tests. */
  readonly now?: number | undefined
}

function NewAutomationButton({
  bridge,
  sessionId,
  disabled,
  onOpenTemplates,
}: {
  readonly bridge: AgentWindowBridge
  readonly sessionId: string
  readonly disabled: boolean
  readonly onOpenTemplates: () => void
}): ReactNode {
  const { t } = bridge
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      portal
      autoFocus
      align="end"
      onClose={() => { setOpen(false) }}
      items={[
        { id: 'describe', label: t('au.new.describe') },
        { id: 'template', label: t('au.new.template') },
        { id: 'empty', label: t('au.new.empty') },
      ]}
      onSelect={(choice) => {
        setOpen(false)
        if (choice === 'describe') {
          bridge.setComposerDraft(sessionId, t('au.describeDraft'))
          return
        }
        if (choice === 'template') {
          onOpenTemplates()
          return
        }
        window.location.hash = '#/automations/new'
        bridge.openAutomationsPanel()
      }}
      anchor={(
        <Button
          size="xs"
          variant="secondary"
          icon={<Plus size={14} />}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => { setOpen(prev => !prev) }}
        >
          {t('au.new')}
        </Button>
      )}
    />
  )
}

function WindowRuleRow({
  rule,
  sessionId,
  bridge,
  names,
  editable,
  online,
  busy,
  now,
  onToggle,
  onRunAgain,
  onOpenRule,
}: {
  readonly rule: AutomationItem
  readonly sessionId: string
  readonly bridge: AgentWindowBridge
  readonly names: Names
  readonly editable: boolean
  readonly online: boolean
  readonly busy: boolean
  readonly now: number
  readonly onToggle: (rule: AutomationItem, next: boolean) => void
  readonly onRunAgain: (rule: AutomationItem) => void
  readonly onOpenRule: (rule: AutomationItem) => void
}): ReactNode {
  const { t, customizeT } = bridge
  const last = lastRunWords(rule, customizeT, now)
  const failedRun = latestFailedRun(rule)
  const lockTitle = !online
    ? t('offline')
    : !editable
      ? t('notAuthorizer')
      : undefined

  return (
    <li className={css.ruleRow} data-off={!rule.on ? 'true' : undefined} data-rule-id={rule.id}>
      <div className={css.ruleTop}>
        <div className={css.ruleMain}>
          <button
            type="button"
            className={css.ruleOpen}
            onClick={() => { onOpenRule(rule) }}
          >
            {rule.title}
          </button>
          <RuleSentence
            rule={rule}
            t={customizeT}
            connections={names.connections}
            agents={names.agents}
          />
        </div>
        <Switch
          size="sm"
          checked={rule.on}
          label={rule.title}
          disabled={!editable || !online || busy}
          title={lockTitle}
          onChange={(next) => { onToggle(rule, next) }}
        />
      </div>
      <div className={css.ruleMeta}>
        <span className={css.lastStatus}>
          <span className={css.dot} data-tone={last.tone} aria-hidden="true" />
          <span>{last.text}</span>
        </span>
        <RunBars runs={rule.history} t={customizeT} />
      </div>
      {failedRun !== undefined && (
        <div className={css.failedActions}>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              const draft = buildFailureInvestigationDraft({
                rule,
                run: failedRun,
                t,
                customizeT,
                connections: names.connections,
                agents: names.agents,
                now,
              })
              bridge.setComposerDraft(sessionId, draft)
            }}
          >
            {t('au.lookIntoIt')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!editable || !online || busy}
            title={lockTitle}
            onClick={() => { onRunAgain(rule) }}
          >
            {t('au.runAgain')}
          </Button>
        </div>
      )}
    </li>
  )
}

/**
 * Render the agent-window Automations right-sidebar tab body.
 * @param props - Session id, service bridge, tab visibility hook, and optional clock override.
 * @returns the Automations tab body.
 */
export function AutomationsTabView({
  sessionId,
  bridge,
  useTabInfo,
  now = Date.now(),
}: AutomationsTabViewProps): ReactNode {
  const { t, customizeT } = bridge
  const { tab, model, apps, agent } = useAgentWindowTab(bridge, sessionId, useTabInfo)
  const { notice, setNotice, run } = useOutcomeNotice(customizeT)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)

  useEffect(() => {
    if (!tab.visible) return
    bridge.ensureAuxKindsLoaded()
  }, [tab.visible, bridge])

  const connections = connectionsOfDirectory(apps.data)
  const agents = model.agents.map(item => ({ id: item.id, name: item.name }))
  const names: Names = { t: customizeT, connections, agents }
  const { inSession, alsoRuns } = partitionWindowAutomations(
    model.automations,
    sessionId,
    agent.workSessionId,
    agent.agentId,
  )
  const hasAny = inSession.length > 0 || alsoRuns.length > 0
  const isLoading = (model.status === 'loading' || model.rulesPending === true) && !hasAny
  const isError = model.status === 'error' && !hasAny
  const approvingRule = approvingId === null
    ? undefined
    : model.automations.find(candidate => candidate.id === approvingId)
  const approvingForm = approvingRule === undefined ? undefined : formOf(approvingRule)

  const handleOpenRule = (rule: AutomationItem): void => {
    openEditor(rule)
    bridge.openAutomationsPanel()
  }

  const handleToggle = (rule: AutomationItem, next: boolean): void => {
    if (next) {
      const form = formOf(rule)
      if (outsideActions(form.actions, connections).length > 0) {
        setApprovingId(rule.id)
        return
      }
    }
    setBusyId(rule.id)
    void run(
      bridge.setRuleActive(rule, next),
      next ? t('au.turnedOn') : t('au.turnedOff'),
    ).finally(() => {
      setBusyId(current => (current === rule.id ? null : current))
    })
  }

  const handleApproveAndTurnOn = (): void => {
    if (approvingRule === undefined) {
      setApprovingId(null)
      return
    }
    const target = approvingRule
    setBusyId(target.id)
    void run(bridge.setRuleActive(target, true, true), t('au.turnedOn')).then((outcome) => {
      if (outcome.ok) setApprovingId(null)
    }).finally(() => {
      setBusyId(current => (current === target.id ? null : current))
    })
  }

  const handleRunAgain = (rule: AutomationItem): void => {
    setBusyId(rule.id)
    void run(bridge.commands.runNow(rule.kind, rule.id), t('au.runStarted')).finally(() => {
      setBusyId(current => (current === rule.id ? null : current))
    })
  }

  const renderRuleSection = (heading: string, rules: readonly AutomationItem[]): ReactNode => (
    rules.length === 0 ? null : (
      <section className={css.section} aria-label={heading}>
        <div className={css.sectionHead}>
          <h3 className={css.sectionTitle}>{heading}</h3>
        </div>
        <ul className={css.list}>
          {rules.map(rule => (
            <WindowRuleRow
              key={`${rule.kind}:${rule.id}`}
              rule={rule}
              sessionId={sessionId}
              bridge={bridge}
              names={names}
              editable={canEditRule(rule, model)}
              online={model.online}
              busy={busyId === rule.id}
              now={now}
              onToggle={handleToggle}
              onRunAgain={handleRunAgain}
              onOpenRule={handleOpenRule}
            />
          ))}
        </ul>
      </section>
    )
  )

  const overlays = (
    <>
      {approvingId !== null && approvingForm !== undefined && (
        <StandingApprovalDialog
          form={approvingForm}
          names={names}
          ruleExists={approvingRule !== undefined}
          busy={approvingRule !== undefined && busyId === approvingRule.id}
          t={t}
          onConfirm={handleApproveAndTurnOn}
          onClose={() => { setApprovingId(null) }}
        />
      )}

      {templatesOpen && (
        <TemplatePickerDialog
          t={t}
          customizeT={customizeT}
          agentId={agent.agentId}
          connections={connections}
          onPick={(draft) => {
            setTemplatesOpen(false)
            openEditor(draft)
            bridge.openAutomationsPanel()
          }}
          onClose={() => { setTemplatesOpen(false) }}
        />
      )}
    </>
  )

  return (
    <AgentWindowTabFrame
      tabId="automations"
      online={model.online}
      viewer={model.viewer === true}
      t={t}
      notice={notice}
      onClearNotice={() => { setNotice(null) }}
      overlays={overlays}
    >
      {model.status === 'error' && hasAny && (
        <div className={`${css.banner} ${css.bannerDanger}`} role="alert">
          <span>{t('error.automations.desc')}</span>
          <Button size="xs" variant="secondary" onClick={bridge.reloadAll}>{t('retry')}</Button>
        </div>
      )}

      {isLoading ? (
        <div className={css.skeletonGroup} role="status" aria-busy="true" aria-label={t('loading.automations')}>
          {[0, 1, 2].map(index => (
            <div key={index} className={css.ruleSkeleton}>
              <Skeleton width="64%" height={13} delayMs={0} />
              <Skeleton width="88%" height={11} delayMs={0} />
              <Skeleton width="46%" height={11} delayMs={0} />
            </div>
          ))}
        </div>
      ) : isError ? (
        <ErrorState
          compact
          illustration="offline"
          title={t('error.automations.title')}
          desc={t('error.automations.desc')}
          retryLabel={t('retry')}
          onRetry={bridge.reloadAll}
        />
      ) : !hasAny ? (
        <EmptyState
          compact
          illustration="automations"
          title={t('au.empty.title', { agent: agent.agentName })}
          body={t('au.empty.body')}
          action={model.viewer === true || !model.online ? undefined : (
            <NewAutomationButton
              bridge={bridge}
              sessionId={sessionId}
              disabled={false}
              onOpenTemplates={() => { setTemplatesOpen(true) }}
            />
          )}
        />
      ) : (
        <>
          <div className={css.topBar}>
            <span />
            <NewAutomationButton
              bridge={bridge}
              sessionId={sessionId}
              disabled={model.viewer === true || !model.online}
              onOpenTemplates={() => { setTemplatesOpen(true) }}
            />
          </div>
          {renderRuleSection(t('au.inSession'), inSession)}
          {renderRuleSection(t('au.alsoRuns', { agent: agent.agentName }), alsoRuns)}
        </>
      )}
    </AgentWindowTabFrame>
  )
}

/**
 * Render the Automations tab chip title.
 * @param props - localized tab title text.
 * @returns the tab title span.
 */
export function AutomationsTabTitle({ label }: { readonly label: string }): ReactNode {
  return <span className={css.tabChipTitle}>{label}</span>
}

/**
 * Render the Automations guide entry capsule inside the right-sidebar blank guide.
 * @param props - guide entry copy and enclosing tab info hook.
 * @returns the guide launch button.
 */
export function AutomationsGuideEntry(
  props: SidebarRightGuideEntryOwnerProps & { readonly useTabInfo: UseSidebarRightTabInfo },
): ReactNode {
  return <AgentWindowGuideEntry icon={<Zap size={16} />} {...props} />
}
