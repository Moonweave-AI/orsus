/**
 * Conversation (D1-D3, F4, H4): new-session hero, session transcript with tool calls, approvals, questions and plan
 * review taking over the composer, queue and todo docks, goal bar, trajectory view and the right sidebar.
 * One component serves /session/new, /session/:id, /session/:id/trajectory and /session/:id/side/:tab so state
 * survives navigation between them. Lands in `ui-conversation`.
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, EmptyState, IconChat, Kbd, Notice, Sheet, Skeleton, toast } from '../../ds/index.ts'
import { ConversationHeader, type ConvView } from '../../domain/ui-conversation/ConversationHeader.tsx'
import { EmptyHero } from '../../domain/ui-conversation/EmptyHero.tsx'
import { InputBar, type CommandId } from '../../domain/ui-conversation/InputBar.tsx'
import { ContextMeter, QueueDock, TodoPanel } from '../../domain/ui-conversation/Docks.tsx'
import { ChatView } from '../../domain/ui-chat/ChatView.tsx'
import { ApprovalPanel } from '../../domain/ui-approval/ApprovalPanel.tsx'
import { QuestionComposer } from '../../domain/ui-user-questions/QuestionComposer.tsx'
import { PlanReviewPanel } from '../../domain/ui-user-questions/PlanReviewPanel.tsx'
import { GoalBar } from '../../domain/ui-goal/GoalBar.tsx'
import { RightSidebar, SIDE_TABS, type SideTab } from '../../domain/ui-sidebar-right/RightSidebar.tsx'
import { TrajectoryView } from '../../domain/ui-trajectory/TrajectoryView.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { useT } from '../../i18n/index.ts'
import { useStore, type Id } from '../../store/index.ts'
import { MODELS, convActions, pendingOf, type Att, type Extra, type Item, type Permission, type Tool } from '../../store/domains/conversation.ts'
import { reportError, useConv, useLive } from './model.ts'
import './i18n.ts'
import css from './conversation.module.css'

function useNarrow(): boolean {
  const [n, setN] = useState(() => matchMedia('(max-width: 1023px)').matches)
  useEffect(() => { const m = matchMedia('(max-width: 1023px)'); const on = (): void => { setN(m.matches) }; m.addEventListener('change', on); return () => { m.removeEventListener('change', on) } }, [])
  return n
}

function NewSession() {
  const t = useT()
  const defaultPerm = useStore((s) => s.settings.defaultPermission)
  const defaultModel = useStore((s) => s.settings.defaultModel)
  const [workspaceId, setWorkspaceId] = useState('ws-atlas')
  const [preset, setPreset] = useState('general')
  const [planMode, setPlanMode] = useState(false)
  const [permission, setPermission] = useState<Permission>(defaultPerm)
  const [model, setModel] = useState(defaultModel || MODELS[0])
  const [effort, setEffort] = useState<Extra['effort']>('medium')
  const [seed, setSeed] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async (text: string, atts: Att[]): Promise<void> => {
    if (busy) return
    setBusy(true)
    try { const id = await convActions.create({ text: text || atts[0]?.name || '', ...(workspaceId ? { workspaceId } : {}), planMode, permission, model, effort, atts }); navigate(ROUTES.session(id)) } catch (e) { reportError(e); setBusy(false) }
  }
  const hero = (
    <EmptyHero workspaceId={workspaceId} onWorkspace={setWorkspaceId} preset={preset} onPreset={setPreset} onSuggestion={(x) => { setSeed(x) }}>
      <InputBar key={seed} variant="hero" autoFocus initialText={seed} live={busy} planMode={planMode} permission={permission} model={model} effort={effort}
        onPlanMode={setPlanMode} onPermission={setPermission} onModel={setModel} onEffort={setEffort} onStop={() => undefined}
        onSend={(text, atts) => { void send(text, atts) }} onCommand={(c) => { if (c === 'plan') setPlanMode((p) => !p); else toast({ title: t('conv.cmd.needsSession'), tone: 'info' }) }} />
    </EmptyHero>
  )
  return <StateGate empty={hero} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>{hero}</StateGate>
}

export function ConversationScreen({ params }: ScreenProps) {
  const t = useT()
  const id = params['id'] as Id | undefined
  const isNew = !id || id === 'new'
  const hash = location.hash
  const view: ConvView = hash.includes('/trajectory') ? 'trajectory' : 'chat'
  const routeTab = params['tab'] as SideTab | undefined
  const session = useStore((s) => (isNew ? undefined : s.c.sessions.find((x) => x.id === id && !x.deletedAt)))
  const conv = useConv(isNew ? undefined : id)
  const live = useLive(isNew ? undefined : id)
  const narrow = useNarrow()
  const [sideOpen, setSideOpen] = useState(!!routeTab)
  const [tab, setTab] = useState<SideTab>(routeTab && SIDE_TABS.includes(routeTab) ? routeTab : 'files')
  const [full, setFull] = useState(false)
  const [previewPath, setPreviewPath] = useState<string | undefined>()
  const [reviewPath, setReviewPath] = useState<string | undefined>()
  const [runStart, setRunStart] = useState(Date.now())
  useEffect(() => { if (routeTab && SIDE_TABS.includes(routeTab)) { setTab(routeTab); setSideOpen(true) } }, [routeTab, id])
  useEffect(() => { if (live) setRunStart(Date.now()) }, [live])
  useEffect(() => { if (id && !isNew) convActions.resumeIfRunning(id) }, [id, isNew])
  useEffect(() => {
    if (!live || !id) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !pendingOf(conv).approval && !(document.activeElement instanceof HTMLInputElement)) convActions.cancel(id) }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [live, id, conv])
  const items: Item[] = conv?.items ?? []
  const deliverables = useMemo(() => [...items].reverse().find((i): i is Extract<Item, { kind: 'deliverables' }> => i.kind === 'deliverables'), [items])
  if (isNew) return <div className={css.root}><div className={css.main}><NewSession /></div></div>
  const agentName = t('conv.agent')
  const extra = conv?.extra
  const pend = pendingOf(conv)
  const openSide = (tb: SideTab): void => { setTab(tb); setSideOpen(true) }
  const openFile = (p: string): void => { setPreviewPath(p); openSide('preview') }
  const openReview = (p?: string): void => { setReviewPath(p); openSide('review') }
  const handlers = {
    onOpenFile: openFile, onOpenReview: openReview, onOpenPlan: () => { openSide('plan') },
    onFork: () => { void convActions.fork(id).then((f) => { navigate(ROUTES.session(f.id)); toast({ title: t('conv.sess.forked'), tone: 'success' }) }).catch(reportError) },
    onRetryTool: (tool: Tool) => { toast({ title: t('conv.retrying', { name: tool.name }), tone: 'info' }) },
  }
  const setView = (v: ConvView): void => { navigate(v === 'chat' ? ROUTES.session(id) : ROUTES.session(id) + '/trajectory') }
  const command = (c: CommandId): void => {
    if (c === 'plan') convActions.setExtra(id, { planMode: !extra?.planMode })
    else if (c === 'compact') { convActions.setExtra(id, { ctx: Math.round((extra?.ctx ?? 0) * 0.3) }); toast({ title: t('conv.ctx.compacted'), tone: 'success' }) }
    else if (c === 'fork') handlers.onFork()
    else if (c === 'review') openReview()
  }
  const side = (
    <RightSidebar tab={tab} onTab={setTab} items={items} files={deliverables?.files ?? []} deliverablesId={deliverables?.id} previewPath={previewPath} onPreview={(p) => { setPreviewPath(p); setTab('preview') }}
      reviewPath={reviewPath} onMark={(item, path, v) => { convActions.markReviewed(id, item, path, v) }} fullscreen={full && !narrow} onFullscreen={() => { setFull((f) => !f) }} onClose={() => { setSideOpen(false); setFull(false) }} />
  )
  return (
    <div className={css.root}>
      <div className={css.main}>
        {session && extra && <ConversationHeader session={session} extra={extra} live={live} needsYou={!!(pend.approval || pend.question || pend.plan)} view={view} onView={setView} sideOpen={sideOpen} onSide={() => { setSideOpen((o) => !o) }} />}
        <StateGate isEmpty={!session}
          empty={<div className={css.center}><EmptyState icon={<IconChat size={20} />} title={t('conv.notFound')} body={t('conv.notFoundBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSession) }}>{t('conv.new')}</Button>} /></div>}
          skeleton={<div className={css.stateBox}><Skeleton width="40%" height={14} /><Skeleton height={14} /><Skeleton width="80%" height={14} /><Skeleton height={64} radius={12} /></div>}
          onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>
          {session && extra && (view === 'trajectory'
            ? <TrajectoryView items={items} />
            : <>
              <ChatView items={items} live={live} runStart={runStart} agent={agentName} handlers={handlers} />
              <div className={css.dockWrap}>
                {extra.goal && <GoalBar goal={extra.goal} onSet={() => undefined}
                  onPause={() => { convActions.setGoal(id, { ...(extra.goal as NonNullable<Extra['goal']>), status: 'paused' }) }} onResume={() => { convActions.setGoal(id, { ...(extra.goal as NonNullable<Extra['goal']>), status: 'active' }) }}
                  onComplete={() => { convActions.setGoal(id, { ...(extra.goal as NonNullable<Extra['goal']>), status: 'complete' }) }} onClear={() => { convActions.setGoal(id, null) }} />}
                <TodoPanel todos={extra.todos} />
                <QueueDock queue={extra.queue} onEdit={(q, text) => { convActions.editQueued(id, q, text) }} onRemove={(q) => { convActions.removeQueued(id, q) }} onSendNow={(q) => { convActions.sendNow(id, q) }} />
                {pend.approval ? <ApprovalPanel req={pend.approval.req} agent={agentName} onDecide={(ok, scope) => { convActions.decideApproval(id, (pend.approval as { id: string }).id, ok, scope) }} />
                  : pend.question ? <QuestionComposer q={pend.question.q} onSubmit={(a) => { convActions.answerQuestion(id, (pend.question as { id: string }).id, a) }} onSkip={() => { convActions.answerQuestion(id, (pend.question as { id: string }).id, pend.question?.q.answers ?? [], true) }} />
                  : pend.plan ? <PlanReviewPanel plan={pend.plan.plan} onDecide={(ok, note) => { convActions.decidePlan(id, (pend.plan as { id: string }).id, ok, note) }} />
                  : <InputBar variant="dock" live={live} planMode={extra.planMode} permission={extra.permission} model={extra.model} effort={extra.effort}
                      onPlanMode={(on) => { convActions.setExtra(id, { planMode: on }) }} onPermission={(p) => { convActions.setExtra(id, { permission: p }) }} onModel={(m) => { convActions.setExtra(id, { model: m }) }} onEffort={(e) => { convActions.setExtra(id, { effort: e }) }}
                      onSend={(text, atts) => { void convActions.send(id, text, atts) }} onStop={() => { convActions.cancel(id) }} onCommand={command} />}
                <div className={css.footRow}>
                  <ContextMeter used={extra.ctx} max={extra.ctxMax} turns={extra.turns} steps={extra.steps} tokens={extra.tokens} onCompact={() => { command('compact') }} />
                  {session.workspaceId && <WorkspaceName id={session.workspaceId} />}
                  <span className={css.hint}>{live ? <>{t('conv.hint.live')} <Kbd>Esc</Kbd></> : <><Kbd>↵</Kbd> {t('conv.hint.send')} · <Kbd>⇧</Kbd><Kbd>↵</Kbd> {t('conv.hint.newline')}</>}</span>
                </div>
              </div>
            </>)}
          {session && !extra && <Notice tone="warn">{t('conv.notFoundBody')}</Notice>}
        </StateGate>
      </div>
      {sideOpen && !narrow && <div className={css.side} data-full={full ? '' : undefined}>{side}</div>}
      {narrow && <Sheet open={sideOpen} onClose={() => { setSideOpen(false) }} title={t('conv.side.title')} width={460}>{side}</Sheet>}
    </div>
  )
}

function WorkspaceName({ id }: { id: string }) {
  const name = useStore((s) => s.c.workspaces.find((w) => w.id === id)?.name ?? '')
  return <span>{name}</span>
}
