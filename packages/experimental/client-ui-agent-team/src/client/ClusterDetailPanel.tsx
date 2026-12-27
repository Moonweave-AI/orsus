/**
 * Right-hand inspector panel of the `Live` tab: what the chosen agent is doing now,
 * inline approval/question resolution, running output, mission steps, cost/model/context facts,
 * pause/stop controls, and direct message box.
 */

import { useCallback, useState, type FormEvent } from 'react'
import {
  Button, EmptyState,
  IconButton,
  IconCheckCircleOutlineRegular,
  IconMaximizeOutlineRegular,
  IconPauseOutlineRegular,
  IconPlayOutlineRegular,
  IconStopFillRegular,
  IconWarningOutlineRegular,
  ProgressTrack,
  conceptIcons,
  isComposingKey,
  Tag,
  TaskStatusIcon,
  Tooltip,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type {
  ClusterAgentItem, ClusterInlinePrompt, ClusterMissionGroup, ClusterPageActions, ClusterPromptDecision,
} from './cluster-types.ts'
import css from './ClusterPage.module.css'

/** Unsent texts and running sends of the Swarm fields, kept by their owner for as long as it stays mounted. */
export interface ClusterDrafts {
  readonly values: Readonly<Record<string, string>>
  readonly write: (key: string, next: (current: string) => string) => void
  /** Drafts whose send has not ended, so that a field shown again cannot send the same text twice. */
  readonly sending: ReadonlySet<string>
  /** Send one draft and empty it when it arrived unchanged. */
  readonly send: (key: string, text: string, deliver: () => Promise<boolean>) => void
}

/**
 * Keep unsent messages and answers, one per agent or question.
 * @returns the stored texts, their writer, and the sends under way.
 */
export function useClusterDrafts(): ClusterDrafts {
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const write = useCallback((key: string, next: (current: string) => string) => {
    setValues(all => ({ ...all, [key]: next(all[key] ?? '') }))
  }, [])
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set())
  const send = useCallback((key: string, text: string, deliver: () => Promise<boolean>) => {
    setSending(keys => new Set(keys).add(key))
    void deliver()
      .then((sent) => { if (sent) write(key, current => current.trim() === text ? '' : current) }, () => undefined)
      .finally(() => { setSending(keys => new Set([...keys].filter(other => other !== key))) })
  }, [write])
  return { values, write, sending, send }
}

/**
 * One draft of the given owner, or of this component when it has none.
 * @param drafts - owner that outlives this component.
 * @param key - identity of the draft.
 * @returns the text and its setter.
 */
export function useDraft(
  drafts: ClusterDrafts | undefined, key: string,
): readonly [string, (next: string) => void] {
  const own = useClusterDrafts()
  const { values, write } = drafts ?? own
  return [values[key] ?? '', (next) => { write(key, () => next) }]
}

/** Props for {@link ClusterInlineQuestionBox}. */
export interface ClusterInlineQuestionProps {
  readonly prompt: ClusterInlinePrompt
  readonly readOnly: boolean
  readonly compact?: boolean
  readonly onDecide: ClusterPageActions['decidePrompt']
  readonly t: TranslateNS<typeof NS>
  /** A Host-supplied text in the language on screen; without it the card shows the English text. */
  readonly resolveText?: ClusterPageActions['resolveText']
  /** Owner of the unsent answer; without it the answer lasts as long as the card. */
  readonly drafts?: ClusterDrafts | undefined
  /** Called when the answer field gets focus. */
  readonly onAnswerFocus?: (() => void) | undefined
}

/**
 * Warm inline approval or question card shared by the Live detail panel and the chat's team panel.
 * @param props - Prompt payload, read-only flag, decision handler, and translator.
 * @returns Actionable approval or question card.
 */
export function ClusterInlineQuestionBox({
  prompt,
  readOnly,
  compact = false,
  onDecide,
  t,
  drafts,
  onAnswerFocus,
  resolveText = text => text.en,
}: ClusterInlineQuestionProps) {
  const [answerDraft, setAnswerDraft] = useDraft(drafts, `answer:${prompt.id}`)
  const [busy, setBusy] = useState(false)
  const firstQuestion = prompt.questions?.[0]
  const options = firstQuestion?.options ?? []
  const isQuestion = prompt.source === 'inbox-question' || prompt.source === 'session-question'

  const detail = prompt.localizedDetail === undefined ? prompt.detail : resolveText(prompt.localizedDetail)
  const fleet = prompt.source === 'fleet-approval'

  const settle = (decision: ClusterPromptDecision, text?: string, choice?: string): void => {
    if (busy || readOnly) return
    setBusy(true)
    void onDecide(prompt, decision, text, choice)
      .then((sent) => { if (sent) setAnswerDraft('') }, () => undefined)
      .finally(() => { setBusy(false) })
  }

  const submitQuestion = (event: FormEvent): void => {
    event.preventDefault()
    if (answerDraft.trim() === '') return
    settle('allow', answerDraft.trim())
  }

  return (
    <div className={compact ? `${css.promptCard} ${css.promptCardCompact}` : css.promptCard} data-cluster-prompt={prompt.source}>
      <div className={css.promptTitle}>{prompt.title}</div>
      {(detail !== undefined || prompt.addedLines !== undefined || prompt.deletedLines !== undefined) && (
        <div className={css.promptDetail}>
          {detail}
          {(prompt.addedLines !== undefined || prompt.deletedLines !== undefined) && (
            <span className={css.diffInline}>
              {detail !== undefined ? ' ' : ''}
              {prompt.addedLines !== undefined && <span className={css.diffPlus}>+{prompt.addedLines}</span>}
              {prompt.deletedLines !== undefined && <span className={css.diffMinus}> −{prompt.deletedLines}</span>}
            </span>
          )}
        </div>
      )}

      {prompt.similar !== undefined && (
        <div className={css.promptDetail}>{t('cluster.similar', { scope: resolveText(prompt.similar) })}</div>
      )}

      {prompt.answerElsewhere === true ? (
        <div className={css.promptActions}>
          <Button variant="secondary" size="sm" disabled={busy || readOnly} onClick={(e) => { e.stopPropagation(); settle('allow') }}>
            {t(prompt.sessionId === undefined ? 'cluster.answerInInbox' : 'cluster.answerInSession')}
          </Button>
        </div>
      ) : isQuestion ? (
        <div className={css.questionControls}>
          {options.length > 0 && (
            <div className={css.promptActions}>
              {options.map(opt => (
                <Button
                  key={opt.label}
                  variant="secondary"
                  size="sm"
                  disabled={busy || readOnly}
                  onClick={(e) => {
                    e.stopPropagation()
                    settle('allow', undefined, opt.label)
                  }}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          )}
          {(!compact || options.length === 0) && (
            // On a map card a click selects the agent and a double click opens its Session; neither belongs to typing.
            <form className={css.inlineAnswerForm} onSubmit={submitQuestion}
              onClick={(e) => { e.stopPropagation() }} onDoubleClick={(e) => { e.stopPropagation() }}>
              <input
                type="text"
                className={css.inlineAnswerInput}
                value={answerDraft}
                disabled={busy || readOnly}
                placeholder={t('cluster.answerPlaceholder')}
                aria-label={t('cluster.answerPlaceholder')}
                onChange={(e) => { setAnswerDraft(e.target.value) }}
                onKeyDown={(e) => { if (e.key === 'Enter' && isComposingKey(e)) e.preventDefault() }}
                onFocus={onAnswerFocus}
              />
              <Button type="submit" variant="primary" size="sm" disabled={busy || readOnly || answerDraft.trim() === ''}>
                {t('cluster.sendAnswer')}
              </Button>
            </form>
          )}
        </div>
      ) : (
        <div className={css.promptActions}>
          <Button
            variant="primary"
            size="sm"
            disabled={busy || readOnly}
            onClick={(e) => {
              e.stopPropagation()
              settle('allow')
            }}
          >
            {t('cluster.allowOnce')}
          </Button>
          {prompt.similar !== undefined && (['allow-session', 'allow-always'] as const).map(standing => (
            <Button
              key={standing}
              variant="secondary"
              size="sm"
              disabled={busy || readOnly}
              onClick={(e) => {
                e.stopPropagation()
                settle(standing)
              }}
            >
              {t(standing === 'allow-session' ? 'cluster.allowSession' : 'cluster.allowAlways')}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || readOnly}
            onClick={(e) => {
              e.stopPropagation()
              settle('deny')
            }}
          >
            {t(fleet ? 'cluster.deny' : 'cluster.notNow')}
          </Button>
        </div>
      )}
    </div>
  )
}

const thousands = (count: number): string => count < 1_000 ? String(count) : `${Math.round(count / 1_000)}k`

/** Amber from 80 percent of a limit, red from all of it. */
const limitTone = (share: number): { readonly tone?: 'warning' | 'danger' } =>
  share >= 1 ? { tone: 'danger' } : share >= 0.8 ? { tone: 'warning' } : {}

/** Props for {@link ClusterDetailPanel}. */
export interface ClusterDetailPanelProps {
  readonly agent: ClusterAgentItem | undefined
  readonly readOnly: boolean
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
  /** Owner of the unsent message and answer; without it they last as long as the panel. */
  readonly drafts?: ClusterDrafts | undefined
  /** False while the page's main column already offers the new mission. */
  readonly offerMission?: boolean
  /** Mission the agent works in, whose plan can be changed here. */
  readonly mission?: ClusterMissionGroup | undefined
}

/**
 * Right-hand inspector showing the chosen agent's live state, pending question/approval,
 * running output, mission checklist, model/cost/workspace facts, and message field.
 * @param props - Selected agent item, read-only state, actions, and translator.
 * @returns Aside element for the `Live` split view.
 */
export function ClusterDetailPanel({ agent, readOnly, actions, t, drafts, offerMission = true, mission }: ClusterDetailPanelProps) {
  const own = useClusterDrafts()
  const kept = drafts ?? own
  const messageKey = `message:${agent?.id ?? ''}`
  const [message, setMessage] = useDraft(kept, messageKey)
  const sending = kept.sending.has(messageKey)
  const planKey = `plan:${mission?.id ?? ''}`
  const [plan, setPlan] = useDraft(kept, planKey)
  const sendingPlan = kept.sending.has(planKey)
  const [adopting, setAdopting] = useState(false)

  if (agent === undefined) {
    return (
      <aside className={css.detailPane} aria-label={t('cluster.agentDetailAria')}>
        <EmptyState
          compact illustration="agents" title={t('cluster.inviteTitle')} body={t('cluster.inviteDetail')}
          action={readOnly || !offerMission ? undefined : (
            <Button variant="secondary" size="sm" onClick={() => { void actions.startNewMission() }}>
              {t('cluster.newMission')}
            </Button>
          )}
        />
      </aside>
    )
  }

  const share = agent.contextFillRatio
  const context = share === undefined
    ? undefined
    : {
      share,
      text: agent.contextUse === undefined
        ? `${Math.round(share * 100)}%`
        : t('cluster.contextOf', { used: thousands(agent.contextUse.used), window: thousands(agent.contextUse.window) }),
    }
  const metaLine = [agent.roleTitle, agent.model].filter(Boolean).join(' · ')
  const ringKind = agent.state === 'waiting' ? 'waiting' : agent.state === 'working' ? 'working' : undefined

  const handleSend = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = message.trim()
    if (trimmed === '' || sending || readOnly) return
    kept.send(messageKey, trimmed, () => actions.sendAgentMessage(agent, trimmed))
  }
  // Where the plan would go to the same Session as the message box, one field is enough.
  const planned = mission !== undefined
    && (mission.agents.length > 1 || (mission.leadSessionId !== undefined && mission.leadSessionId !== agent.sessionId))
    ? mission : undefined
  const handlePlan = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = plan.trim()
    if (planned === undefined || trimmed === '' || sendingPlan || readOnly) return
    kept.send(planKey, trimmed, () => actions.sendPlanWish(planned, trimmed))
  }
  // A panel the person types in stays with its agent, even when another one becomes the busiest.
  const keepShown = (): void => { actions.selectAgent(agent.id) }

  return (
    <aside className={css.detailPane} aria-label={t('cluster.agentDetailAria')} data-detail-agent={agent.id}>
      <div className={css.detailHead}>
        <span className={css.avatarWrap} data-ring={ringKind}>
          <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.name} size={40} live={agent.state === 'working'} presence={false} />
        </span>
        <div className={css.detailIdentity}>
          <span className={css.detailNameRow}>
            <strong className={css.detailName}>{agent.name}</strong>
            {agent.paused && <Tag>{t('cluster.pausedState')}</Tag>}
          </span>
          <span className={css.detailMeta}>{metaLine !== '' ? metaLine : agent.subtitle}</span>
        </div>
        <div className={css.detailActions}>
          {agent.canPause && (
            <Tooltip label={t(agent.paused ? 'cluster.resumeAgent' : 'cluster.pauseAgent')}>
              <IconButton
                icon={agent.paused ? IconPlayOutlineRegular : IconPauseOutlineRegular}
                label={t(agent.paused ? 'cluster.resumeAgent' : 'cluster.pauseAgent')}
                size="xs"
                onClick={() => { void actions.toggleAgentPaused(agent) }}
              />
            </Tooltip>
          )}
          {agent.canStop && (
            <Tooltip label={t('cluster.stopAgent')}>
              <IconButton
                icon={IconStopFillRegular}
                label={t('cluster.stopAgent')}
                size="xs"
                onClick={() => { void actions.stopAgentWork(agent) }}
              />
            </Tooltip>
          )}
          <Tooltip label={t('page.openSession')}>
            <IconButton
              icon={IconMaximizeOutlineRegular}
              label={t('page.openSession')}
              size="xs"
              onClick={() => { void actions.openAgentSession(agent.sessionId, agent.leadSessionId, agent.residentId) }}
            />
          </Tooltip>
        </div>
      </div>

      <div className={css.detailBody}>
        {agent.prompt !== undefined ? (
          <ClusterInlineQuestionBox
            key={agent.prompt.id} prompt={agent.prompt} readOnly={readOnly} onDecide={actions.decidePrompt} t={t}
            resolveText={actions.resolveText}
            drafts={kept} onAnswerFocus={keepShown}
          />
        ) : (
          <div className={css.doingNowBox}>
            <span className={css.sectionLabel}>{t('cluster.doingNow')}</span>
            <p className={css.doingNowText}>{agent.subtitle}</p>
          </div>
        )}

        {!readOnly && (
          <div className={css.promptActions}>
            {agent.residentId === undefined
              ? (
                <Button
                  variant="secondary" size="sm" disabled={adopting}
                  onClick={() => {
                    setAdopting(true)
                    void actions.adoptAgent(agent).finally(() => { setAdopting(false) })
                  }}
                >
                  <conceptIcons.add size={16} />
                  <span>{t(adopting ? 'agent.adopting' : 'agent.adoptAndConfigure')}</span>
                </Button>
              )
              : (
                <Button variant="ghost" size="sm" onClick={() => { actions.configureAgent(agent.residentId as string) }}>
                  {t('agent.permissionsConfig')}
                </Button>
              )}
            {agent.missionId?.startsWith('project:') === true && (
              <Button
                variant="ghost" size="sm"
                onClick={() => { actions.navigateSource('task', agent.missionId?.slice('project:'.length) ?? '') }}
              >
                <conceptIcons.project size={16} />
                <span>{t('cluster.openProject')}</span>
              </Button>
            )}
          </div>
        )}

        {agent.outputLines.length > 0 && (
          <div>
            <div className={css.sectionLabel}>{t('cluster.lastThing')}</div>
            <pre className={css.outputPre}>{agent.outputLines.join('\n')}</pre>
          </div>
        )}

        {agent.steps.length > 0 && (
          <div className={css.stepList}>
            <div className={css.sectionLabel}>{t('cluster.itsPart')}</div>
            {agent.steps.map(step => (
              <div key={step.id} className={css.stepRow} data-step-state={step.state}>
                <span className={css.stepIcon} data-step-state={step.state}>
                  {step.state === 'done'
                    ? <IconCheckCircleOutlineRegular size={16} />
                    : step.state === 'waiting'
                      ? <conceptIcons.approval size={16} />
                      : step.state === 'error'
                        ? <IconWarningOutlineRegular size={16} />
                        : <TaskStatusIcon status={step.state === 'running' ? 'progress' : 'todo'} size={16} />}
                </span>
                <span className={step.state === 'pending' ? css.stepTextMuted : css.stepText}>{step.label}</span>
                {step.meta !== undefined && <span className={css.stepMeta}>{step.meta}</span>}
              </div>
            ))}
          </div>
        )}

        <div className={css.factsGrid}>
          {agent.worksIn !== undefined && (
            <div className={css.factRow}>
              <span className={css.factLabel}>{t('cluster.worksIn')}</span>
              <span className={css.factValue}>{agent.worksIn}</span>
            </div>
          )}
          {agent.model !== undefined && (
            <div className={css.factRow}>
              <span className={css.factLabel}>{t('model')}</span>
              <span className={css.factValue}>{agent.model}</span>
            </div>
          )}
          {agent.costLabel !== undefined && (
            <div className={css.factRow}>
              <span className={css.factLabel}>{t('cluster.cost')}</span>
              <span className={css.factValue}>
                {agent.costLabel}
                {agent.costShare !== undefined && (
                  <ProgressTrack
                    className={css.factTrack} value={agent.costShare} {...limitTone(agent.costShare)}
                    label={t('cluster.cost')} valueText={agent.costLabel}
                  />
                )}
              </span>
            </div>
          )}
          {agent.tokenLabel !== undefined && (
            <div className={css.factRow}>
              <span className={css.factLabel}>{t('kpi.tokens')}</span>
              <span className={css.factValue}>{agent.tokenLabel}</span>
            </div>
          )}
          {context !== undefined && (
            <div className={css.factRow}>
              <span className={css.factLabel}>{t('fleet.contextMeter')}</span>
              <span className={css.factValue}>
                {context.text}
                <ProgressTrack
                  className={css.factTrack} value={context.share} {...limitTone(context.share)}
                  label={t('fleet.contextMeter')} valueText={context.text}
                />
              </span>
            </div>
          )}
        </div>
      </div>

      {planned !== undefined && !readOnly && (
        <form className={css.planComposerWrap} onSubmit={handlePlan} data-plan-composer>
          <div className={css.composerBox}>
            <input
              type="text"
              className={css.composerInput}
              value={plan}
              disabled={sendingPlan}
              placeholder={t('cluster.changePlanPlaceholder')}
              aria-label={t('cluster.changePlanPlaceholder')}
              onChange={(e) => { setPlan(e.target.value) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && isComposingKey(e)) e.preventDefault() }}
              onFocus={keepShown}
            />
            <button
              type="submit"
              className={plan.trim() !== '' ? `${css.sendCircle} ${css.sendCircleActive}` : css.sendCircle}
              disabled={sendingPlan || plan.trim() === ''}
              aria-label={t('cluster.sendPlanWishAria')}
            >
              <kit.IconArrowUp size={16} />
            </button>
          </div>
        </form>
      )}

      <form className={css.detailComposerWrap} onSubmit={handleSend}>
        <div className={css.composerBox}>
          <input
            type="text"
            className={css.composerInput}
            value={message}
            disabled={sending || readOnly}
            placeholder={t('cluster.tellAgent', { name: agent.name })}
            aria-label={t('cluster.tellAgent', { name: agent.name })}
            onChange={(e) => { setMessage(e.target.value) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && isComposingKey(e)) e.preventDefault() }}
            onFocus={keepShown}
          />
          <button
            type="submit"
            className={message.trim() !== '' && !readOnly ? `${css.sendCircle} ${css.sendCircleActive}` : css.sendCircle}
            disabled={sending || readOnly || message.trim() === ''}
            aria-label={t('cluster.sendMessageAria', { name: agent.name })}
          >
            <kit.IconArrowUp size={16} />
          </button>
        </div>
      </form>
    </aside>
  )
}
