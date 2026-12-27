/**
 * The Automations page at `#/automations`: the grouped table of rules or the create column, the rule page at
 * `#/automations/new` and `#/automations/<id>`, and the reminders set for Sessions.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { TriangleAlert, Trash2 } from 'lucide-react'
import { ErrorBar,
  Button, Dialog, EmptyState, SearchField, Skeleton, Toast, isComposingKey, kit, popupSelector,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { AutomationItem, CustomizeController, CustomizeModel } from './controller.ts'
import { DetailBackRow, HeaderShowsWayBack } from './DetailBackRow.tsx'
import { WorkspaceLoadError } from './WorkspaceLoadError.tsx'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import type { ReminderModel, ReminderRow } from './reminders.ts'
import { useOutcomeNotice } from './outcome-notice.ts'
import { NO_APPS, type AppsModel } from './automations/apps.ts'
import { CreateColumn, TemplateStrip, type ComposerDraft, type Draft } from './automations/Create.tsx'
import { readPanel, rememberEdit, writePanel } from './automations/drafts.ts'
import { ApprovalDialog, ApprovalList } from './automations/fields.tsx'
import { manualRunNotice } from './automations/History.tsx'
import { formatShortTime } from './automations/format.ts'
import { emptyForm, formOf, outsideActions, type Names, type RuleForm } from './automations/model.ts'
import { formOfDraft, takeDraft } from './automations/open.ts'
import type { Proposer } from './automations/proposal.ts'
import { automationsHash, parseAutomationsHash, type AutomationsRoute } from './automations/route.ts'
import { RulePage, type EditorDraft } from './automations/RulePage.tsx'
import { RulesView, type RowCommands } from './automations/Table.tsx'
import { TEMPLATES, formOfTemplate } from './automations/templates.ts'
import css from './Automations.module.css'

const { Badge, ErrorState } = kit

const REMINDER_STATE = {
  active: 'reminderActive', paused: 'paused', review: 'reminderReview', ended: 'reminderEnded',
} as const satisfies Record<ReminderRow['state'], CustomizeKey>

/**
 * Reminders that agents and members set for Sessions, in the cards the automations use. The section is absent while
 * there is no reminder to list and while the Host does not let this viewer read them.
 * @param props - copy, reminder list, search query, and row actions.
 * @returns the section, or nothing when refused or without reminders.
 */
export function RemindersSection({
  t, reminders, q, readOnly, onOpenSession, onDelete, onRetry,
}: {
  readonly t: CustomizeT
  readonly reminders: ReminderModel
  readonly q: string
  readonly readOnly: boolean
  readonly onOpenSession: (row: ReminderRow) => void
  readonly onDelete: (row: ReminderRow) => void
  readonly onRetry: () => void
}): ReactNode {
  if (reminders.status === 'refused' || (reminders.status !== 'error' && reminders.rows.length === 0)) return null
  const needle = q.toLowerCase()
  const rows = reminders.rows.filter(row => needle === ''
    || [row.title, row.instruction, row.setBy.name ?? '', row.sessionTitle ?? ''].some(text => text.toLowerCase().includes(needle)))
  let body: ReactNode
  if (reminders.rows.length === 0) {
    body = (
      <ErrorState compact illustration="offline" title={t('remindersCouldNotLoad')} desc={t('theConnectionToTheWorkspace')}
        retryLabel={t('retry')} onRetry={onRetry} />
    )
  } else if (rows.length === 0) {
    body = <p className={css.caption}>{t('noMatches')}</p>
  } else {
    body = (
      <div className={css.autoGrid} role="table" aria-label={t('reminders')}>
        {rows.map((row) => {
          const setter = row.setBy.name ?? t(row.setBy.kind === 'person' ? 'reminderAMember' : 'reminderAnAgent')
          return (
            <article key={row.id} className={css.autoCard} role="row" data-dim={row.state === 'paused' || row.state === 'ended'}>
              <div className={css.autoCardTop}>
                <div className={css.shelfBody} role="cell">
                  <span className={css.shelfTop}>
                    <span className={css.shelfTitle}>{row.title}</span>
                  </span>
                  <span className={`${css.ds} ${css.trunc}`}>{t('reminderSetBy', { name: setter })}</span>
                  {row.instruction !== row.title && <span className={css.cardDs}>{row.instruction}</span>}
                </div>
              </div>
              <div className={css.autoMetaGrid}>
                <div className={css.autoMetaItem}>
                  <span className={css.autoMetaLabel}>{t('reminderSession')}</span>
                  <span className={`${css.autoMetaVal} ${css.trunc}`}>{row.sessionTitle ?? t('reminderUnknownSession')}</span>
                </div>
                <div className={css.autoMetaItem}>
                  <span className={css.autoMetaLabel}>{t('nextRun')}</span>
                  <span className={`${css.autoMetaVal} ${css.trunc}`}>
                    {row.state === 'ended' ? '—' : formatShortTime(Date.parse(row.nextAt))}
                  </span>
                </div>
              </div>
              <div className={css.autoCardFoot}>
                <Badge>{t(REMINDER_STATE[row.state])}</Badge>
                <span className={css.grow} />
                <Button variant="ghost" size="xs" disabled={!row.canOpen} aria-label={t('openSessionOf', { name: row.title })} onClick={() => { onOpenSession(row) }}>{t('openSession')}</Button>
                {!readOnly && (
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Trash2 size={14} />}
                    aria-label={t('deleteAutomation', { name: row.title })}
                    onClick={() => { onDelete(row) }}
                  />
                )}
              </div>
            </article>
          )
        })}
      </div>
    )
  }
  return (
    <section className={css.peekSec} aria-label={t('reminders')}>
      <div className={css.sectionLabel}>{t('reminders')}</div>
      {body}
    </section>
  )
}

/** Whether a model is set up; `hasModel` is undefined while that is unknown. */
export interface ModelAvailability {
  readonly hasModel?: boolean | undefined
}

/** Panel-local drafts, owned by the mounted client plugin and partitioned by Space and member. */
export interface AutomationPanelState {
  route?: AutomationsRoute | undefined
  draft?: Draft | undefined
  composer?: ComposerDraft | undefined
  readonly edits: Map<string, EditorDraft>
}

/** Props of the Automations page. */
export interface AutomationsPageProps {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<CustomizeModel>
  readonly drafts?: Map<string, AutomationPanelState> | undefined
  readonly useAutomationAccess?: SnapshotSelectorHook<{ readonly spaceId?: string | null | undefined }> | undefined
  readonly commands: CustomizeController
  readonly useReminders?: SnapshotSelectorHook<ReminderModel> | undefined
  readonly reminderCommands?: {
    readonly reload: () => void
    readonly remove: (id: ReminderRow['id']) => Promise<boolean>
    readonly openSession: (sessionId: string) => void
  } | undefined
  /** Connected apps; absent in a deployment without the integrations service. */
  readonly useApps?: SnapshotSelectorHook<AppsModel> | undefined
  readonly useModels?: SnapshotSelectorHook<ModelAvailability> | undefined
  /** Drafts a rule from a sentence; absent where no Session can be opened. */
  readonly propose?: Proposer | undefined
  /** Title of a Session, for the line that says where a rule was made. */
  readonly sessionTitle?: ((sessionId: string) => string | undefined) | undefined
  /** Shows the opened rule in the window header with a way back; absent where the page has no header above it. */
  readonly setCrumb?: ((name: string | null, back: () => void) => void) | undefined
}

const useNoAccess: SnapshotSelectorHook<{ readonly spaceId?: string | null | undefined }> = select => select({})
const NO_REMINDERS: ReminderModel = { status: 'refused', rows: [] }
const useNoReminders: SnapshotSelectorHook<ReminderModel> = select => select(NO_REMINDERS)
const useNoApps: SnapshotSelectorHook<AppsModel> = select => select(NO_APPS)
const UNKNOWN_MODELS: ModelAvailability = {}
const useUnknownModels: SnapshotSelectorHook<ModelAvailability> = select => select(UNKNOWN_MODELS)

/** Where the closed template strip is remembered on this computer. */
const STRIP_KEY = 'orsus.automations.templates'

function useRoute(panel: AutomationPanelState): readonly [AutomationsRoute, (next: AutomationsRoute) => void, string] {
  const [hash, setHash] = useState(() => window.location.hash === '#/automations' && panel.route !== undefined
    ? automationsHash(panel.route) : window.location.hash)
  useEffect(() => {
    if (window.location.hash === '#/automations' && hash !== window.location.hash) {
      window.history.replaceState(window.history.state, '', hash)
    }
  }, [])
  useEffect(() => {
    const read = (): void => { setHash(window.location.hash) }
    window.addEventListener('hashchange', read)
    window.addEventListener('popstate', read)
    return () => { window.removeEventListener('hashchange', read); window.removeEventListener('popstate', read) }
  }, [])
  const route = useMemo(() => parseAutomationsHash(hash), [hash])
  useEffect(() => {
    if (hash.startsWith('#/automations')) panel.route = route
  }, [route, hash, panel])
  const go = useCallback((next: AutomationsRoute): void => {
    window.location.hash = automationsHash(next)
    setHash(window.location.hash)
  }, [])
  return [route, go, hash]
}

/** A new rule named by the address, as the app page's "Create automation" links it. */
function draftFromAddress(hash: string, agent: string): Draft | undefined {
  const params = new URLSearchParams(hash.split('?')[1] ?? '')
  const connection = params.get('connection')
  if (connection === null) return undefined
  const form = emptyForm(agent)
  return { mode: 'own', form: { ...form, trigger: { ...form.trigger, type: 'integration', connection, trigger: params.get('trigger') ?? '' } } }
}

function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.view} role="status" aria-busy="true" aria-label={label}>
      <div className={css.viewBar} />
      {[0, 1, 2, 3].map(row => (
        <div key={row} className={css.skRow}>
          <Skeleton height={13} width={160 + (row % 3) * 32} />
          <Skeleton height={10} width={240 + (row % 2) * 48} />
        </div>
      ))}
    </div>
  )
}

/**
 * Render the Automations page.
 * @param props - copy, models, commands, and the optional services for apps, drafting, and reminders.
 * @returns the page.
 */
export function AutomationsPage(props: AutomationsPageProps): ReactNode {
  const model = props.useModel(state => state)
  const useAccess = props.useAutomationAccess ?? useNoAccess
  const spaceId = useAccess(state => state.spaceId)
  const scope = JSON.stringify([spaceId, model.selfId, model.viewer === true])
  return <AutomationPanel key={scope} {...props} model={model} scope={scope} spaceId={spaceId} />
}

function AutomationPanel({
  t, commands, useReminders = useNoReminders, reminderCommands, useApps = useNoApps, useModels = useUnknownModels,
  propose, sessionTitle, setCrumb, drafts, scope, model, spaceId,
}: AutomationsPageProps & {
  readonly scope: string
  readonly model: CustomizeModel
  readonly spaceId: string | null | undefined
}): ReactNode {
  const scoped = Boolean(spaceId && model.selfId && model.viewer !== true)
  const [panel] = useState<AutomationPanelState>(() => scoped ? drafts?.get(scope) ?? readPanel(scope) : { edits: new Map() })
  const [storageFailed, setStorageFailed] = useState(false)
  const persist = useCallback(() => {
    if (scoped) setStorageFailed(!writePanel(scope, panel))
  }, [scope, panel, scoped])
  useEffect(() => {
    if (!scoped || !drafts) return
    drafts.set(scope, panel)
    if (drafts.size > 8) drafts.delete(drafts.keys().next().value ?? '')
  }, [scope, panel, drafts, scoped])
  const reminders = useReminders(state => state)
  const apps = useApps(state => state)
  const { hasModel } = useModels(state => state)
  const [route, go, hash] = useRoute(panel)
  useEffect(persist, [persist, route])
  const [chosen, setChosen] = useState<{ readonly seq: number; readonly draft?: Draft | undefined }>({ seq: 0, draft: hash.includes('?') ? undefined : panel.draft })
  const [query, setQuery] = useState('')
  const [strip, setStrip] = useState(() => window.localStorage.getItem(STRIP_KEY) !== 'hidden')
  const [dropping, setDropping] = useState<ReminderRow | null>(null)
  const [approving, setApproving] = useState<{
    readonly mode: 'one' | 'all'
    readonly safe: readonly AutomationItem[]
    readonly outside: readonly { readonly item: AutomationItem; readonly form: RuleForm }[]
  } | null>(null)
  const { notice, setNotice, report, run } = useOutcomeNotice(t)
  const readOnly = model.viewer === true
  const agent = model.agents[0]?.id ?? ''
  const names: Names = { t, connections: apps.connections, agents: model.agents, groups: model.replyGroups }
  const openSession = reminderCommands?.openSession

  const openDraft = (draft: Draft): void => {
    panel.edits.delete('')
    panel.draft = draft
    setChosen(current => ({ seq: current.seq + 1, draft }))
    go({ view: 'new' })
  }
  const openNew = (): void => {
    setChosen(current => ({ seq: current.seq + 1, draft: panel.draft }))
    go({ view: 'new' })
  }
  const back = useCallback((): void => {
    panel.route = { view: 'list' }
    persist()
    setChosen(current => ({ seq: current.seq + 1 }))
    go({ view: 'list' })
  }, [go, panel, persist])
  const clearNew = (): void => {
    panel.edits.delete('')
    panel.draft = undefined
    panel.composer = undefined
    persist()
  }
  const opened = route.view === 'list' ? null
    : route.view === 'new' ? t('newAutomation') : model.automations.find(candidate => candidate.id === route.id)?.title ?? null
  useEffect(() => { setCrumb?.(opened, back) }, [setCrumb, opened, back])
  const pick = (template: (typeof TEMPLATES)[number], selected = agent, allowed = apps.connections): void => {
    openDraft({ mode: 'template', template: template.id, form: formOfTemplate(template, t, selected, allowed),
      allowed: allowed.map(connection => connection.id) })
  }
  const showStrip = (shown: boolean): void => {
    setStrip(shown)
    window.localStorage.setItem(STRIP_KEY, shown ? 'shown' : 'hidden')
  }

  // A draft handed over by openEditor() is taken when its address arrives.
  useEffect(() => {
    if (route.view !== 'new') return
    const handed = takeDraft()
    const incoming = handed === undefined ? draftFromAddress(hash, agent) : { mode: 'ask' as const, form: formOfDraft(handed) }
    if (incoming !== undefined) openDraft(incoming)
  }, [hash])

  const keyStateRef = useRef({ readOnly, routeView: route.view, openNew, back })
  keyStateRef.current = { readOnly, routeView: route.view, openNew, back }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || isComposingKey(event) || event.ctrlKey || event.metaKey || event.altKey) return
      // Dialogs, menus, and text fields own their keys.
      if (document.querySelector(`[aria-modal="true"], ${popupSelector}`) !== null) return
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]') !== null) return
      const current = keyStateRef.current
      if (event.key === 'n' && !current.readOnly && current.routeView === 'list') current.openNew()
      else if (event.key === 'Escape' && current.routeView !== 'list') current.back()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])

  const canChange = (rule: AutomationItem): boolean => (
    !readOnly && (model.selfId === undefined || rule.authorizer === undefined || rule.authorizer === model.selfId)
  )

  const confirmApproving = (): void => {
    if (approving === null) return
    const pending = approving
    setApproving(null)
    const doneLabel = t(pending.mode === 'all' ? 'allResumed' : 'resumed')
    for (const rule of pending.safe) {
      void run(commands.setAutomationActive(rule.kind, rule.id, true), doneLabel)
    }
    for (const { item: rule } of pending.outside) {
      void run(commands.setAutomationActive(rule.kind, rule.id, true, true), doneLabel)
    }
  }

  const [running] = useState(() => new Set<string>())
  const runNow = async (rule: AutomationItem): Promise<void> => {
    if (!canChange(rule) || running.has(rule.id)) return
    if (!model.online) {
      setNotice({ text: t('au.offlineRun'), tone: 'danger' })
      return
    }
    running.add(rule.id)
    setNotice({ text: t('au.requestRun') })
    try {
      const result = await commands.runNow(rule.kind, rule.id)
      if (!result.ok) report(result, t('runStarted'))
      else setNotice(manualRunNotice(t, result.value, rule.history))
    } finally {
      running.delete(rule.id)
    }
  }

  const rows: RowCommands = {
    toggle: (rule) => {
      if (!canChange(rule)) return
      if (!rule.on) {
        const form = formOf(rule)
        if (outsideActions(form.actions, apps.connections).length > 0) {
          setApproving({ mode: 'one', safe: [], outside: [{ item: rule, form }] })
          return
        }
      }
      void run(commands.setAutomationActive(rule.kind, rule.id, !rule.on), t(rule.on ? 'paused' : 'resumed'))
    },
    runNow: (rule) => { void runNow(rule) },
    copy: (rule) => { void run(commands.duplicateAutomationItem(rule.kind, rule.id), t('duplicated')) },
    rename: (rule, title) => { void run(commands.renameAutomation(rule.kind, rule.id, title), t('au.renamed')) },
    remove: (rule) => {
      if (route.view === 'rule') back()
      void run(commands.deleteAutomationItem(rule.kind, rule.id), t('automationDeleted'))
    },
    setAll: (on) => {
      const targets = model.automations.filter(rule => rule.on !== on && canChange(rule))
      if (!on) {
        for (const rule of targets) {
          void run(commands.setAutomationActive(rule.kind, rule.id, false), t('allPaused'))
        }
        return
      }
      const safe: AutomationItem[] = []
      const outside: { readonly item: AutomationItem; readonly form: RuleForm }[] = []
      for (const rule of targets) {
        const form = formOf(rule)
        if (outsideActions(form.actions, apps.connections).length > 0) outside.push({ item: rule, form })
        else safe.push(rule)
      }
      if (outside.length > 0) {
        setApproving({ mode: 'all', safe, outside })
        return
      }
      for (const rule of safe) {
        void run(commands.setAutomationActive(rule.kind, rule.id, true), t('allResumed'))
      }
    },
  }

  const create = (
    <CreateColumn saved={panel.composer} remember={(state) => { panel.composer = state; persist() }}
      t={t} propose={propose} hasModel={hasModel} connections={apps.connections}
      context={{ agents: model.agents, connections: apps.connections, projects: model.projects }}
      onDraft={openDraft} onPick={pick} />
  )
  const item = route.view === 'rule' ? model.automations.find(candidate => candidate.id === route.id) : undefined
  const draft = route.view === 'new' ? chosen.draft ?? draftFromAddress(hash, agent) : undefined
  const rulePage = (stored: typeof item): ReactNode => (
    <RulePage key={stored?.id ?? `draft-${chosen.seq}`} t={t} item={stored} draft={stored === undefined ? draft : undefined}
      saved={readOnly || hash.includes('?') ? undefined : panel.edits.get(stored?.id ?? '')}
      onDiscard={() => { clearNew(); back() }}
      remember={(state) => {
        if (readOnly || hash.includes('?')) return
        rememberEdit(panel, stored?.id ?? '', state)
        persist()
      }}
      initial={stored === undefined ? draft?.form ?? emptyForm(agent) : formOf(stored)} model={model} apps={apps} propose={propose}
      hasModel={hasModel} openSession={openSession} sessionTitle={sessionTitle} commands={rows} onBack={back}
      onSave={async (next) => {
        const outcome = await run(commands.saveAutomation(next, stored), stored === undefined ? t('automationCreated') : t('automationSaved'))
        if (outcome.ok) {
          if (stored === undefined) clearNew()
          else {
            panel.edits.delete(stored.id)
            persist()
          }
        }
        return outcome
      }}
      onDryRun={(next, data) => commands.dryRunDraft(next, data)}
      onHookSecret={renew => commands.createWebhookSecret(renew)}
      onTurnOn={(rule) => { void run(commands.setAutomationActive(rule.kind, rule.id, true), t('au.turnedOn')) }} />
  )

  let body: ReactNode
  if (model.status === 'error') {
    body = <WorkspaceLoadError t={t} onRetry={() => { commands.reload() }} />
  } else if (model.status === 'loading' || model.rulesPending === true) {
    body = <ListSkeleton label={t('loading')} />
  } else if (route.view === 'new') {
    body = readOnly
      ? (
        <EmptyState illustration="locked" title={t('au.viewOnlyTitle')} body={t('au.readOnly')}
          action={<Button variant="primary" size="md" onClick={back}>{t('au.backToList')}</Button>} />
      )
      : draft !== undefined ? rulePage(undefined) : (
        <>
          <DetailBackRow label={t('au.backToList')} onBack={back} />
          {create}
        </>
      )
  } else if (route.view === 'rule') {
    body = item === undefined ? (
      <EmptyState illustration="missing" title={t('au.notFound')} body={t('au.notFoundBody')}
        action={<Button variant="primary" size="md" onClick={back}>{t('au.backToList')}</Button>} />
    ) : rulePage(item)
  } else {
    body = (
      <RulesView items={model.automations} names={names} people={model.people ?? []} selfId={model.selfId} readOnly={readOnly}
        query={query} onQuery={setQuery} commands={rows} now={Date.now()} onOpen={(id) => { go({ view: 'rule', id }) }}
        onNew={readOnly ? undefined : openNew} stripShown={strip} onStrip={showStrip}
        strip={!readOnly && strip ? <TemplateStrip t={t} onPick={pick} onAll={openNew} onClose={() => { showStrip(false) }} /> : undefined}>
        {readOnly ? <EmptyState illustration="automations" title={t('noAutomationsYet')} /> : create}
      </RulesView>
    )
  }

  const listing = route.view === 'list' && model.status === 'ready' && model.rulesPending !== true
  return (
    <div className={css.page} data-automation-page="">
      <div className={css.scroll} role="region" aria-label={t('automations')}>
        {setCrumb === undefined && <h1 className={css.srOnly}>{t('automations')}</h1>}
        {storageFailed && <ErrorBar onDismiss={() => { setStorageFailed(false) }}>{t('au.storageFailed')}</ErrorBar>}
        {!readOnly && listing && panel.draft !== undefined && (
          <div className={css.notice}>
            <Button variant="secondary" size="sm" onClick={openNew}>{t('au.resumeDraft')}</Button>
            <Button variant="ghost" size="sm" onClick={() => { clearNew(); setChosen(current => ({ seq: current.seq + 1 })) }}>
              {t('au.discardDraft')}
            </Button>
          </div>
        )}
        {readOnly && listing && <p className={css.banner} role="status">{t('au.readOnly')}</p>}
        <HeaderShowsWayBack.Provider value={setCrumb !== undefined}>{body}</HeaderShowsWayBack.Provider>
        {listing && reminderCommands !== undefined && reminders.status !== 'refused' && (reminders.status === 'error' || reminders.rows.length > 0) && (
          <div className={css.reminders}>
            {model.automations.length === 0 && (
              <SearchField className={css.search} value={query} onChange={setQuery} ariaLabel={t('search')} placeholder={t('au.find')} clearLabel={t('clearSearch')} />
            )}
            <RemindersSection t={t} reminders={reminders} q={query} readOnly={readOnly}
              onOpenSession={(row) => { reminderCommands.openSession(row.sessionId) }} onDelete={setDropping}
              onRetry={reminderCommands.reload} />
          </div>
        )}
      </div>
      {approving !== null && (
        <ApprovalDialog t={t} confirmLabel={t('au.approveTurnOn')} onCancel={() => { setApproving(null) }} onConfirm={confirmApproving}>
          <p className={css.note}>{t(approving.outside.length > 1 ? 'au.approveAllLead' : 'au.approveLead')}</p>
          {approving.mode === 'one' && approving.outside[0] !== undefined ? (
            <ApprovalList form={approving.outside[0].form} names={names} />
          ) : (
            approving.outside.map(({ item: rule, form }) => (
              <section key={`${rule.kind}:${rule.id}`} aria-label={rule.title}>
                <div className={css.strong}>{rule.title}</div>
                <ApprovalList form={form} names={names} />
              </section>
            ))
          )}
        </ApprovalDialog>
      )}
      {dropping !== null && reminderCommands !== undefined && (
        <Dialog soft title={t('deleteAutomation', { name: dropping.title })} size="sm" closeLabel={t('close')} onClose={() => { setDropping(null) }}
          footer={<><Button variant="ghost" onClick={() => { setDropping(null) }}>{t('cancel')}</Button><Button variant="danger-solid" onClick={() => {
            const { id } = dropping
            setDropping(null)
            setNotice(null)
            void reminderCommands.remove(id).then(
              (removed) => { setNotice(removed ? { text: t('reminderDeleted'), tone: 'success' } : { text: t('reminderDeleteFailed'), tone: 'danger' }) },
              () => { setNotice({ text: t('reminderDeleteFailed'), tone: 'danger' }) },
            )
          }}>{t('delete')}</Button></>}>
          <p className={css.note}>{t('deleteReminderConfirm')}</p>
        </Dialog>
      )}
      {notice !== null && (
        <Toast
          text={notice.text}
          {...notice.tone === 'danger' ? { icon: <TriangleAlert size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
          {...notice.openInbox === true ? { actions: [{ label: t('au.seeInbox'), onClick: () => { window.location.hash = '#/inbox' } }] }
            : notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { setNotice(null); void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }}
          onDone={() => { setNotice(null) }}
        />
      )}
    </div>
  )
}
