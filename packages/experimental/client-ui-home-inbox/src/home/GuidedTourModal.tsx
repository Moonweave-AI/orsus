/** Interactive 5-step first-run guided tour modal with live background panel navigation and 1-click starter creation. */
import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  BrandMark, IconAgentPresetOutlineRegular, IconCheckCircleFillRegular, IconCheckOutlineRegular,
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconCordisPluginOutlineRegular, IconFolderKanbanOutlineRegular, IconHomeOutlineRegular,
  IconPlusOutlineRegular, IconRightUpOutlineRegular, IconSettingsOutlineRegular,
  IconSkillOutlineRegular, IconWarningTriangleOutlineRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { HomeTranslate } from './model.ts'
import type { HomeOutcome } from './outcome.ts'
import {
  extractCreatedId, markTourSeen, TOUR_STEPS, type TourSpaceStatus, type TourState, type TourStepId, type TourStepMeta,
} from './tour.ts'
import css from './GuidedTourModal.module.css'

const FIRST_STEP: TourStepMeta = { id: 'home', panel: 'home' }

/** Props of {@link GuidedTourModal}. */
export interface GuidedTourModalProps {
  readonly t: HomeTranslate
  /** Whether the modal is visible. */
  readonly open: boolean
  /** Zero-based index of the current tour step (0..4). */
  readonly step: number
  /** Live Space entity counts and model readiness. */
  readonly status: TourSpaceStatus
  /** Execute a workspace action such as `createDoc`, `writeDoc`, `createAgent`, `createProject`, or `createTask`. */
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Move to another step index. */
  readonly onStepChange: (step: number) => void
  /** Dismiss or close the modal. */
  readonly onClose: () => void
  /** Complete onboarding when the user clicks Finish & Explore on step 5. */
  readonly onFinish?: (() => void) | undefined
  /** Navigate the background main panel when a step activates. */
  readonly onNavigatePanel?: ((panel: string) => void) | undefined
  /** Open Settings -> Models. */
  readonly onOpenModels?: (() => void) | undefined
  /** Open a newly created doc by id. */
  readonly onOpenDoc?: ((docId: string) => void) | undefined
  /** Open the Automations panel. */
  readonly onOpenAutomations?: (() => void) | undefined
}

/** Props of {@link GuidedTourOverlay}, which mounts the tour in `shell.overlay`. */
export interface GuidedTourOverlayProps {
  readonly t: HomeTranslate
  readonly useTour: SnapshotSelectorHook<TourState>
  readonly useStatus: SnapshotSelectorHook<TourSpaceStatus>
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onStepChange: (step: number) => void
  readonly onClose: () => void
  readonly onFinish?: (() => void) | undefined
  readonly onNavigatePanel?: ((panel: string) => void) | undefined
  readonly onOpenModels?: (() => void) | undefined
  readonly onOpenDoc?: ((docId: string) => void) | undefined
  readonly onOpenAutomations?: (() => void) | undefined
}

interface StepError {
  readonly step: TourStepId
  readonly message: string
  readonly needsModel?: boolean
}

function stepIcon(id: TourStepId): ReactNode {
  switch (id) {
    case 'home': return <IconHomeOutlineRegular size={20} />
    case 'docs': return <IconSkillOutlineRegular size={20} />
    case 'agents': return <IconAgentPresetOutlineRegular size={20} />
    case 'projects': return <IconFolderKanbanOutlineRegular size={20} />
    case 'customize': return <IconCordisPluginOutlineRegular size={20} />
  }
}

/**
 * Render the 5-step interactive guided tour dialog.
 * @param props - copy, step state, live Space status, action runner, and navigation callbacks.
 * @returns the modal dialog, or null when closed.
 */
export function GuidedTourModal({
  t, open, step, status, run, onStepChange, onClose, onFinish, onNavigatePanel, onOpenModels, onOpenDoc, onOpenAutomations,
}: GuidedTourModalProps): ReactNode {
  const titleId = useId()
  const docInputId = useId()
  const agentNameId = useId()
  const agentRoleId = useId()
  const projectNameId = useId()
  const taskTitleId = useId()

  const [docTitle, setDocTitle] = useState(() => t('tour.step.docs.defaultTitle'))
  const [createdDocId, setCreatedDocId] = useState<string | null>(null)
  const [agentName, setAgentName] = useState(() => t('tour.step.agents.defaultName'))
  const [agentRole, setAgentRole] = useState(() => t('tour.step.agents.defaultRole'))
  const [createdAgent, setCreatedAgent] = useState(false)
  const [projectName, setProjectName] = useState(() => t('tour.step.projects.defaultProject'))
  const [taskTitle, setTaskTitle] = useState(() => t('tour.step.projects.defaultTask'))
  const [createdWork, setCreatedWork] = useState(false)
  const [busyStep, setBusyStep] = useState<TourStepId | null>(null)
  const [stepError, setStepError] = useState<StepError | null>(null)

  const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, step))
  const current = TOUR_STEPS[clamped] ?? FIRST_STEP
  const isFirst = clamped === 0
  const isLast = clamped === TOUR_STEPS.length - 1

  const dismiss = (): void => {
    markTourSeen(status.spaceId)
    onClose()
  }

  const finish = (): void => {
    markTourSeen(status.spaceId)
    onFinish?.()
    onClose()
  }

  useEffect(() => {
    if (!open) return
    onNavigatePanel?.(current.panel)
  }, [open, current.panel, onNavigatePanel])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      markTourSeen(status.spaceId)
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [open, status.spaceId, onClose])

  if (!open) return null

  const stepDone: Readonly<Record<TourStepId, boolean>> = {
    home: status.modelsConfigured,
    docs: createdDocId !== null || status.docsCount > 0,
    agents: createdAgent || status.agentsCount > 0,
    projects: createdWork || (status.projectsCount > 0 && status.tasksCount > 0),
    customize: false,
  }

  const createWelcomePage = async (): Promise<void> => {
    const title = docTitle.trim()
    if (title === '') { setStepError({ step: 'docs', message: t('tour.inputRequired') }); return }
    setBusyStep('docs')
    setStepError(null)
    try {
      const created = await run('createDoc', { title })
      if (!created.ok) { setStepError({ step: 'docs', message: t(created.key) }); return }
      const docId = extractCreatedId(created.value)
      if (docId !== undefined) {
        const written = await run('writeDoc', { id: docId, text: t('tour.step.docs.defaultBody') })
        if (!written.ok) setStepError({ step: 'docs', message: t(written.key) })
        setCreatedDocId(docId)
      } else {
        setCreatedDocId('created')
      }
    } finally {
      setBusyStep(null)
    }
  }

  const createStarterAgent = async (): Promise<void> => {
    const name = agentName.trim()
    const role = agentRole.trim()
    if (name === '') { setStepError({ step: 'agents', message: t('tour.inputRequired') }); return }
    setBusyStep('agents')
    setStepError(null)
    try {
      const created = await run('createAgent', {
        name,
        ...(role === '' ? {} : { role }),
        prompt: t('tour.step.agents.defaultPrompt'),
      })
      if (!created.ok) {
        setStepError({
          step: 'agents',
          message: t(created.key),
          needsModel: created.key === 'reason.agent.model-required',
        })
        return
      }
      setCreatedAgent(true)
    } finally {
      setBusyStep(null)
    }
  }

  const createStarterWork = async (): Promise<void> => {
    const name = projectName.trim()
    const title = taskTitle.trim()
    if (name === '' || title === '') { setStepError({ step: 'projects', message: t('tour.inputRequired') }); return }
    setBusyStep('projects')
    setStepError(null)
    try {
      const proj = await run('createProject', { name })
      if (!proj.ok) { setStepError({ step: 'projects', message: t(proj.key) }); return }
      const projectId = extractCreatedId(proj.value)
      if (projectId !== undefined) {
        const task = await run('createTask', { title, project: projectId })
        if (!task.ok) { setStepError({ step: 'projects', message: t(task.key) }); return }
      }
      setCreatedWork(true)
    } finally {
      setBusyStep(null)
    }
  }

  const currentError = stepError?.step === current.id ? stepError : null

  const renderStatusBadge = (): ReactNode => {
    if (current.id === 'home') {
      if (status.modelsConfigured) {
        const label = status.modelCount > 0
          ? t('tour.step.home.modelsReady', { count: status.modelCount })
          : t('tour.step.home.modelReadySingle')
        return <span className={css.statusPill} data-tone="success"><IconCheckOutlineRegular size={12} />{label}</span>
      }
      return <span className={css.statusPill} data-tone="warning"><IconWarningTriangleOutlineRegular size={12} />{t('tour.step.home.modelsMissing')}</span>
    }
    if (current.id === 'docs' && status.docsCount > 0) {
      return <span className={css.statusPill} data-tone="success"><IconCheckOutlineRegular size={12} />{t('tour.alreadyHave', { count: status.docsCount })}</span>
    }
    if (current.id === 'agents' && status.agentsCount > 0) {
      return <span className={css.statusPill} data-tone="success"><IconCheckOutlineRegular size={12} />{t('tour.alreadyHave', { count: status.agentsCount })}</span>
    }
    if (current.id === 'projects' && (status.projectsCount > 0 || status.tasksCount > 0)) {
      return <span className={css.statusPill} data-tone="success"><IconCheckOutlineRegular size={12} />{t('tour.alreadyHave', { count: status.projectsCount + status.tasksCount })}</span>
    }
    return null
  }

  const renderStepContent = (): ReactNode => {
    if (current.id === 'home') {
      return (
        <div className={css.actionCard}>
          <p className={css.hintText}>{t('tour.step.home.modelsHint')}</p>
          {onOpenModels !== undefined && (
            <div className={css.actionRow}>
              <lab.Button v={status.modelsConfigured ? 'secondary' : 'primary'} icon={IconSettingsOutlineRegular}
                onClick={() => { dismiss(); onOpenModels() }}>
                {t('tour.step.home.openModels')}
              </lab.Button>
            </div>
          )}
        </div>
      )
    }

    if (current.id === 'docs') {
      return (
        <div className={css.actionCard}>
          <div className={css.fields}>
            <div className={css.field}>
              <label htmlFor={docInputId} className={css.fieldLabel}>{t('tour.step.docs.fieldTitle')}</label>
              <input id={docInputId} className={css.input} value={docTitle}
                onChange={(event) => { setDocTitle(event.target.value); setStepError(null) }} />
            </div>
          </div>
          <div className={css.actionRow}>
            <lab.Button v="primary" icon={IconPlusOutlineRegular} disabled={busyStep === 'docs'}
              onClick={() => { void createWelcomePage() }}>
              {busyStep === 'docs' ? t('tour.creating') : t('tour.step.docs.action')}
            </lab.Button>
            {createdDocId !== null && (
              <>
                <span className={css.feedbackOk} role="status">
                  <IconCheckCircleFillRegular size={15} />
                  {t('tour.created')}
                </span>
                <lab.Button v="ghost" size="sm" icon={IconRightUpOutlineRegular} onClick={() => {
                  dismiss()
                  if (createdDocId !== 'created' && onOpenDoc !== undefined) onOpenDoc(createdDocId)
                  else onNavigatePanel?.('docs')
                }}>
                  {t('tour.step.docs.openCreated')}
                </lab.Button>
              </>
            )}
          </div>
          {currentError !== null && (
            <div className={css.feedbackErr} role="alert">
              <IconWarningTriangleOutlineRegular size={14} />
              <span>{currentError.message}</span>
            </div>
          )}
        </div>
      )
    }

    if (current.id === 'agents') {
      return (
        <div className={css.actionCard}>
          <div className={css.fields}>
            <div className={css.field}>
              <label htmlFor={agentNameId} className={css.fieldLabel}>{t('tour.step.agents.fieldName')}</label>
              <input id={agentNameId} className={css.input} value={agentName}
                onChange={(event) => { setAgentName(event.target.value); setStepError(null) }} />
            </div>
            <div className={css.field}>
              <label htmlFor={agentRoleId} className={css.fieldLabel}>{t('tour.step.agents.fieldRole')}</label>
              <input id={agentRoleId} className={css.input} value={agentRole}
                onChange={(event) => { setAgentRole(event.target.value); setStepError(null) }} />
            </div>
          </div>
          <div className={css.actionRow}>
            <lab.Button v="primary" icon={IconPlusOutlineRegular} disabled={busyStep === 'agents'}
              onClick={() => { void createStarterAgent() }}>
              {busyStep === 'agents' ? t('tour.creating') : t('tour.step.agents.action')}
            </lab.Button>
            {createdAgent && (
              <span className={css.feedbackOk} role="status">
                <IconCheckCircleFillRegular size={15} />
                {t('tour.created')}
              </span>
            )}
          </div>
          {currentError !== null && (
            <div className={css.feedbackErr} role="alert">
              <IconWarningTriangleOutlineRegular size={14} />
              <span className={css.grow}>{currentError.message}</span>
              {currentError.needsModel === true && onOpenModels !== undefined && (
                <lab.Button v="ghost" size="xs" onClick={() => { dismiss(); onOpenModels() }}>
                  {t('tour.step.home.openModels')}
                </lab.Button>
              )}
            </div>
          )}
        </div>
      )
    }

    if (current.id === 'projects') {
      return (
        <div className={css.actionCard}>
          <div className={css.fields}>
            <div className={css.field}>
              <label htmlFor={projectNameId} className={css.fieldLabel}>{t('tour.step.projects.fieldProject')}</label>
              <input id={projectNameId} className={css.input} value={projectName}
                onChange={(event) => { setProjectName(event.target.value); setStepError(null) }} />
            </div>
            <div className={css.field}>
              <label htmlFor={taskTitleId} className={css.fieldLabel}>{t('tour.step.projects.fieldTask')}</label>
              <input id={taskTitleId} className={css.input} value={taskTitle}
                onChange={(event) => { setTaskTitle(event.target.value); setStepError(null) }} />
            </div>
          </div>
          <div className={css.actionRow}>
            <lab.Button v="primary" icon={IconPlusOutlineRegular} disabled={busyStep === 'projects'}
              onClick={() => { void createStarterWork() }}>
              {busyStep === 'projects' ? t('tour.creating') : t('tour.step.projects.action')}
            </lab.Button>
            {createdWork && (
              <span className={css.feedbackOk} role="status">
                <IconCheckCircleFillRegular size={15} />
                {t('tour.created')}
              </span>
            )}
          </div>
          {currentError !== null && (
            <div className={css.feedbackErr} role="alert">
              <IconWarningTriangleOutlineRegular size={14} />
              <span>{currentError.message}</span>
            </div>
          )}
        </div>
      )
    }

    return (
      <div className={css.cardGrid}>
        <div className={css.featureCard}>
          <h3 className={css.featureTitle}>{t('tour.step.customize.cardPluginsTitle')}</h3>
          <p className={css.featureDesc}>{t('tour.step.customize.cardPluginsDesc')}</p>
          {onNavigatePanel !== undefined && (
            <div>
              <lab.Button v="secondary" size="sm" onClick={() => { onNavigatePanel('customize') }}>
                {t('tour.step.customize.openCustomize')}
              </lab.Button>
            </div>
          )}
        </div>
        <div className={css.featureCard}>
          <h3 className={css.featureTitle}>{t('tour.step.customize.cardAutoTitle')}</h3>
          <p className={css.featureDesc}>{t('tour.step.customize.cardAutoDesc')}</p>
          {onOpenAutomations !== undefined && (
            <div>
              <lab.Button v="secondary" size="sm" onClick={() => { finish(); onOpenAutomations() }}>
                {t('tour.step.customize.openAutomations')}
              </lab.Button>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className={css.backdrop} onClick={(event) => { if (event.target === event.currentTarget) dismiss() }}>
      <div className={css.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className={css.header}>
          <div className={css.headerBrand}>
            <BrandMark size={18} label="" />
            <span className={css.headerTitle}>{t('tour.title')}</span>
          </div>
          <span className={css.progressBadge}>
            {t('tour.progress', { current: clamped + 1, total: TOUR_STEPS.length })}
          </span>
          <lab.IconButton icon={IconCloseOutlineRegular} label={t('tour.close')} size="xs" onClick={dismiss} />
        </header>

        <nav className={css.stepper} aria-label={t('tour.stepNav')}>
          {TOUR_STEPS.map((item, index) => {
            const active = index === clamped
            const done = stepDone[item.id]
            return (
              <button key={item.id} type="button" className={css.stepTab}
                data-active={active} data-done={done} aria-current={active ? 'step' : undefined}
                onClick={() => { setStepError(null); onStepChange(index) }}>
                <span className={css.stepBar} aria-hidden="true" />
                <span className={css.stepTabLabel}>
                  {done && <span className={css.stepTabCheck} aria-hidden="true"><IconCheckOutlineRegular size={11} /></span>}
                  <span>{t(`tour.step.${item.id}.label`)}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className={css.body}>
          <div className={css.hero}>
            <span className={css.heroIcon} aria-hidden="true">{stepIcon(current.id)}</span>
            <div className={css.heroText}>
              <div className={css.heroTitleRow}>
                <h2 id={titleId} className={css.title}>{t(`tour.step.${current.id}.title`)}</h2>
                {renderStatusBadge()}
              </div>
              <p className={css.desc}>{t(`tour.step.${current.id}.desc`)}</p>
            </div>
          </div>
          {renderStepContent()}
        </div>

        <footer className={css.footer}>
          {!isLast && <lab.Button v="ghost" size="sm" onClick={dismiss}>{t('tour.skip')}</lab.Button>}
          <span className={css.grow} />
          {!isFirst && (
            <lab.Button v="secondary" size="sm" icon={IconChevronLeftOutlineRegular}
              onClick={() => { setStepError(null); onStepChange(clamped - 1) }}>
              {t('tour.back')}
            </lab.Button>
          )}
          {isLast
            ? (
              <lab.Button v="primary" size="sm" icon={IconCheckOutlineRegular} onClick={finish}>
                {t('tour.finish')}
              </lab.Button>
            )
            : (
              <lab.Button v="primary" size="sm"
                onClick={() => { setStepError(null); onStepChange(clamped + 1) }}>
                {t('tour.next')}
                <lab.I icon={IconChevronRightOutlineRegular} size={14} />
              </lab.Button>
            )}
        </footer>
      </div>
    </div>
  )
}

/**
 * Shell overlay host that subscribes to tour and Space status snapshots so the guided tour survives panel switches.
 * @param props - reactive hooks, translator, and navigation/action callbacks.
 * @returns the active modal, or null while closed.
 */
export function GuidedTourOverlay({
  t, useTour, useStatus, run, onStepChange, onClose, onFinish, onNavigatePanel, onOpenModels, onOpenDoc, onOpenAutomations,
}: GuidedTourOverlayProps): ReactNode {
  const tour = useTour(current => current)
  const status = useStatus(current => current)
  return (
    <GuidedTourModal
      t={t}
      open={tour.open}
      step={tour.step}
      status={status}
      run={run}
      onStepChange={onStepChange}
      onClose={onClose}
      onFinish={onFinish}
      onNavigatePanel={onNavigatePanel}
      onOpenModels={onOpenModels}
      onOpenDoc={onOpenDoc}
      onOpenAutomations={onOpenAutomations}
    />
  )
}
