import { formatReadableWorkspaceName } from '@moonweaveai/orsus-api-session-controller/readable-names'
import { SpaceErrorBanner, spaceErrorText, spaceFailureText, spaceSaidText } from './SpaceErrorBanner.tsx'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/orsus-space/references'
import { appLocale } from './format-locale.ts'
import { SpaceBacklinks } from './SpaceBacklinks.tsx'
import { CopyContentReference, SpaceContentReference } from './SpaceContentReference.tsx'
import { SpaceTaskLocation } from './SpaceTaskLocation.tsx'
import { commentAgentAuthors, directoryAssignee, directoryRunRefusal, recordAssignees } from './assignees.ts'
import { SpacePageActivity } from './SpaceTeamActivity.tsx'
import { contentReferenceAccessKey } from './reference-access.ts'
import type { ResolveLinkedContent } from './SpaceLinkedContent.tsx'
import { spacePagePath } from './page-location.ts'
import { spaceRunLabel } from './run-outcome.ts'
import { projectLink, projectScope } from './project.ts'
import { SpaceAiReview } from './SpaceNativeWork.tsx'
/** The workspace page: a page tree and the open page, board, or table. */

import { useCallback, useEffect, useMemo, useRef, useState, type CompositionEvent, type FocusEvent, type ReactNode } from 'react'
import { ErrorBar, EmptyState, ErrorState, IconButton, PropertyPill,
  Button,
  FileTypeIcon,
  IconFolderOpenOutlineRegular,
  Input,
  ProgressTrack,
  Switch,
  StateDot,
  IconBrowseOutlineRegular,
  MarkdownText,
  Menu,
  Modal,
  Sheet,
  Toast,
  IconEllipsisOutlineRegular,
  IconDeliverDocRegular,
  IconDatabaseOutlineRegular,
  IconChecklistOutlineRegular,
  IconNewChatOutlineRegular,
  IconShareOutlineRegular,
  IconSettingsOutlineRegular,
  IconPlayOutlineRegular,
  IconClockOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconRefreshOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCheckOutlineRegular,
  IconPlusOutlineRegular, isComposingKey, formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime, PropsRenderFactories, PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { AgentRecord, PageRecord, TaskStatus } from '@moonweaveai/orsus-api-space-controller/types'
import { TASK_STATUSES, teamMembers, transitionTask } from '@moonweaveai/orsus-space/types'
import type { SpaceKey } from './locales.ts'
import type { SpaceActions, SpaceDocumentDraft, SpaceScreen } from './store.ts'
import { diffLines } from 'diff'
import Papa from 'papaparse'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-documentpreview/client'
import type { SpaceInjected } from './index.ts'
import { SpaceCreationWizard } from './SpaceCreationWizard.tsx'
import { SpaceCardPeek } from './SpaceCardPeek.tsx'
import { spaceCardPeekId } from './card-peek.ts'
import { displayPageTitle } from './page-title.ts'
import css from './SpacePage.module.css'
import { SpaceDocumentEditor } from './SpaceDocumentEditor.tsx'
import { documentMarkdown } from './document-markdown.ts'
import { SpaceComments, type SpaceCommentContext } from './SpaceComments.tsx'
import type { SpaceCommentSelection } from './SpaceCommentAnchors.tsx'
import { SpaceSourceEditor, type SpaceSourceEditorProps } from './SpaceSourceEditor.tsx'
import { SpaceSearch } from './SpaceSearch.tsx'
import { SpaceAgentWorkspace } from './SpaceAgentWorkspace.tsx'
import { SpaceIconPicker, SpaceIconValue } from './SpaceIconPicker.tsx'
import { SpaceTaskComposer } from './SpaceTaskComposer.tsx'
import { SpaceTaskExecution } from './SpaceTaskExecution.tsx'
import { SpacePageTitle } from './SpacePageTitle.tsx'
import { SpacePageAttributes } from './SpacePageAttributes.tsx'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { AgreementField, ManagementField, PlanEditor } from './SpaceTaskManagement.tsx'
import { SpaceDocumentBlock, SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { SpaceRevisionHistory } from './SpaceRevisionHistory.tsx'
import { SpaceList } from './SpaceList.tsx'
import { SpaceLanding, SpaceLandingHeading, type SpaceLandingCreate } from './SpaceLanding.tsx'
import landingCss from './SpaceLanding.module.css'
import { SpacePublicLink } from './SpacePublicLink.tsx'
import managementCss from './SpaceManagementFlows.module.css'
import { SpaceMembers } from './SpaceMembers.tsx'
import { resolveSpaceViewer } from './member-directory.ts'
import { AccessRequests, BlockAuthors, RequestAccess, TemplateLibrary } from './SpaceDocsAccess.tsx'
import { SpaceSettings } from './SpaceSettings.tsx'
import { SpaceTrash } from './SpaceTrash.tsx'
import { SpaceDatabaseView } from './SpaceDatabaseView.tsx'
import './SpaceViewSlot.ts'
import { databaseRows, rowValues } from './view-rows.ts'
import type { ViewRendererKindsInjected } from './view-renderer-kinds.ts'

/** Translate one space-page key. */
export type SpaceTranslate = (key: SpaceKey, values?: Record<string, string | number>) => string

/** Props the page reads. The slot host also passes framework fields. */
export type SpacePageProps = Omit<SpaceInjected, 'navigate' | 'humanTask' | 'useSpaceTree' | 'setSpaceTreeOpen' | 'setSpaceBranchOpen'>
& PropsRenderFactories & PropsRenderSlots<'space.agent.conversation' | 'space.database.view'> & Pick<PropsRuntime<'main'>, 'useResource'>
& ViewRendererKindsInjected

type NativeReviewProps = Pick<SpaceInjected, 'requestNativeReview'> & Pick<PropsRuntime<'main'>, 'useResource'>

import type { SpaceDestination } from './navigation.ts'

/**
 * Render the workspace shell and the selected page with contextual editing panels.
 * @param props - observable screen, actions, localization, and registered preview renderers.
 * @returns the workspace page.
 */
export function SpacePage({
  actions: store,
  useSpace,
  t,
  openSession,
  openFiles,
  openDocument,
  publicLinks,
  openPage: activatePage,
  peekCard,
  claimDock,
  navigationTrail,
  renderFactorySlot,
  renderSlot,
  useViewRendererKinds,
  loadModels,
  loadPermissionPresets,
  loadDirectories,
  pickDirectory,
  loadContentReferences,
  resolveContentReference,
  openContentReference,
  requestNativeReview,
  startSso,
  saveMemberDescription,
  docs,
  useResource,
}: SpacePageProps) {
  const screen = useSpace(value => value)
  const viewRendererKinds = useViewRendererKinds(value => value)
  const [models, setModels] = useState<Awaited<ReturnType<SpaceInjected['loadModels']>> | null>(null)
  const [modelError, setModelError] = useState<string | null>(null)
  const [modelLoading, setModelLoading] = useState(false)
  const modelRequest = useRef<Promise<void>>()
  const modelCatalogMounted = useRef(false)
  useEffect(() => {
    modelCatalogMounted.current = true
    return () => { modelCatalogMounted.current = false }
  }, [])
  const reloadModels = useCallback((): Promise<void> => {
    if (modelRequest.current !== undefined) return modelRequest.current
    setModelError(null)
    setModelLoading(true)
    const request = Promise.resolve().then(loadModels).then((catalog) => {
      if (modelCatalogMounted.current) setModels(catalog)
    }, (error: unknown) => {
      if (modelCatalogMounted.current) setModelError(spaceFailureText(error, t))
    }).finally(() => {
      modelRequest.current = undefined
      if (modelCatalogMounted.current) setModelLoading(false)
    })
    modelRequest.current = request
    return request
  }, [loadModels])
  const surface = screen.surface ?? 'page'
  // Without an open Space, only the list, where an archived Space is restored, and the two surfaces without Space content remain.
  const destination = screen.spaceId === null && screen.noneOpen === true && surface !== 'create' && surface !== 'help' ? 'all' : surface
  const [navigationSerial, setNavigationSerial] = useState<number | undefined>(undefined)
  const [panel, setPanel] = useState<
    | 'share'
    | 'appearance'
    | 'permissions'
    | 'history'
    | 'activity'
    | 'comments'
    | 'database'
    | 'actions'
    | null
  >(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [projectManagement, setProjectManagement] = useState(false)
  const [appearancePart, setAppearancePart] = useState<'icon' | 'cover' | 'page'>('page')
  const [creatingInitialSpace, setCreatingInitialSpace] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  if (navigationSerial !== screen.contentNavigation?.serial) {
    setNavigationSerial(screen.contentNavigation?.serial)
    if (screen.contentNavigation != null) {
      const target = screen.contentNavigation.destination
      if (target === 'project-management') setProjectManagement(true)
      else if (target === 'search') setSearchOpen(true)
      else { setPanel(null); setSearchOpen(false) }
    }
  }
  const [commentContext, setCommentContext] = useState<SpaceCommentContext | null>(null)
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null)
  const commentRequest = useRef(0)
  const commentPage = useRef(screen.pageId)
  useEffect(() => {
    commentPage.current = screen.pageId; commentRequest.current += 1
    setCommentContext(null); setActiveCommentId(null)
  }, [screen.pageId, screen.spaceId, screen.actorId])
  const [agentTab, setAgentTab] = useState<'chat' | 'activity' | 'settings'>('chat')
  const [htmlSource, setHtmlSource] = useState(false)
  const [copyTarget, setCopyTarget] = useState('')
  const pageUpload = useRef<HTMLInputElement>(null)
  const avatarUpload = useRef<HTMLInputElement>(null)
  const [viewName, setViewName] = useState('')
  const [externalTitle, setExternalTitle] = useState('')
  const [externalUri, setExternalUri] = useState('')
  const snapshot = screen.snapshot?.space.id === screen.spaceId ? screen.snapshot : null
  const referenceAccessKey = useMemo(() => contentReferenceAccessKey(snapshot), [snapshot])
  const resolveAuthorizedReference = useMemo<ResolveLinkedContent>(
    () => (reference, signal) => resolveContentReference(reference, signal),
    [resolveContentReference, referenceAccessKey, screen.referenceAccessVersion],
  )
  const referenceRevisions = useMemo(() => Object.fromEntries(
    snapshot?.pages.map(item => [item.id, item.headRevisionId]) ?? []), [snapshot?.pages])
  const referenceDetails = useMemo(() => Object.fromEntries(snapshot?.taskMeta.map(item => [item.pageId,
    [item.objective, item.acceptanceCriteria].filter(Boolean).join('\n\n')]) ?? []), [snapshot?.taskMeta])
  // A missing or trashed page reads as the Space landing.
  const page = snapshot?.pages.find(item => item.id === screen.pageId && item.lifecycle === 'active')
  const historyPageId = panel === 'history' ? page?.id : undefined
  const historyHeadId = panel === 'history' ? page?.headRevisionId : undefined
  useEffect(() => {
    if (historyPageId !== undefined) void store.loadRevisionHistory(historyPageId)
  }, [historyPageId, historyHeadId, store])
  const agent = snapshot?.agents.find(item => item.pageId === page?.id)
  const needsModels = destination === 'agent' || (destination === 'page' && agent !== undefined && agentTab === 'settings')
  useEffect(() => {
    if (needsModels) void reloadModels()
  }, [needsModels, reloadModels])
  const comments = snapshot?.comments.filter(item => item.pageId === page?.id) ?? []
  const discussionShown = panel === 'comments' && destination === 'page' && page !== undefined && commentContext?.pageId === page.id
  // The inline discussion occupies the right side, so a peek or sheet replaces it. Hidden composers keep their text.
  useEffect(() => {
    if (!discussionShown) return
    const hide = (): void => { setPanel(current => current === 'comments' ? null : current) }
    let release: (() => void) | undefined
    let mounted = true
    // A claim can flush another panel's React tree, so it runs outside this effect.
    queueMicrotask(() => {
      if (!mounted) return
      release = claimDock(() => { hide(); return true })
      if (release === undefined) hide()
    })
    return () => { mounted = false; release?.() }
  }, [discussionShown, claimDock])
  const commentActor = screen.actorId ?? 'owner'
  const beginComment = async (anchor: string, unit: SpaceCommentContext['unit'], selection?: SpaceCommentSelection): Promise<void> => {
    /* v8 ignore next -- callers render only while a page is open */
    if (page === undefined) return
    const request = ++commentRequest.current
    const prepared = await store.prepareComment(page.id, page.headRevisionId)
    if (prepared === null || request !== commentRequest.current || commentPage.current !== page.id) return
    setCommentContext({ ...prepared, anchor, unit, ...(selection === undefined ? {} : { selection }) })
    setActiveCommentId(null)
    setPanel('comments')
  }
  const openComment = useCallback((id: string): void => {
    const comment = snapshot?.comments.find(item => item.id === id)
    if (comment === undefined) return
    setCommentContext({ pageId: comment.pageId, revisionId: comment.revisionId,
      anchor: comment.anchor, unit: comment.anchorUnit, selection: comment.selection })
    let root = comment
    const visited = new Set<string>()
    while (root.parentId !== null && !visited.has(root.id)) {
      visited.add(root.id)
      const parent = snapshot?.comments.find(item => item.id === root.parentId)
      if (parent === undefined) break
      root = parent
    }
    setActiveCommentId(root.id)
    setPanel('comments')
  }, [snapshot?.comments])
  const selectedView = snapshot?.views.find(
    view => view.id === screen.selectedViewId && view.databasePageId === page?.id,
  )
  const links =
    snapshot === null || page === undefined ? [] : (snapshot.referenceSources ?? []).filter(item => item.toPageId === page.id)
  const revision = snapshot?.revisions.find(item => item.id === page?.headRevisionId)
  const isDatabase = page?.organizationRole === 'database'
  const databaseDescription = isDatabase ? (revision?.text ?? revision?.preview)?.split(/\r?\n/).find(line => line.trim() !== '')?.trim() : undefined
  const audience = snapshot?.pageMeta.find(item => item.pageId === page?.id)?.audience ?? 'space'
  const pageId = page?.id
  const publicLinkActions = useMemo(() => pageId === undefined || publicLinks === undefined
    ? undefined : publicLinks(pageId), [pageId, publicLinks])
  const canRequestPublicLink = publicLinkActions !== undefined && page?.kind === 'content'
    && page.bodyKind === 'prose' && page.lifecycle === 'active'
  const members = snapshot?.members.filter(item => item.status === 'active').map(item => ({
    id: item.principalId,
    name: snapshot.principals.find(principal => principal.id === item.principalId)?.displayName ?? item.principalId,
  })) ?? []
  const snapshotPages = snapshot?.pages ?? []
  const snapshotAgents = snapshot?.agents ?? []
  const parentablePageIds = snapshot?.creatableParentPageIds ?? []
  const activeMounts = snapshot?.mounts.filter(mount => mount.status === 'active') ?? []
  const activePages = snapshotPages.filter(item => item.lifecycle === 'active')
  const propertyValues = snapshot?.propertyValues ?? []
  const databaseProperties = snapshot?.databases.find(item => item.pageId === page?.id)?.properties ?? []
  const referenceRevision = page === undefined ? null : store.referenceRevision(page.id)
  const pageSourceReference = screen.spaceId !== null && page !== undefined && referenceRevision !== null
    ? { type: 'page' as const, spaceId: screen.spaceId, pageId: page.id, revisionId: referenceRevision } : undefined
  const pageSourceEditorProps = (source: NonNullable<typeof page>, text: string): SpaceSourceEditorProps => ({
    reference: pageSourceReference, loadContentReferences, pageId: source.id, revisionId: source.headRevisionId,
    title: source.title, t, text, draft: screen.documentDrafts[source.id],
    locked: source.locked || source.bodyKind === 'external',
    onChange: (next, base) => { void store.saveDocument(source.id, next, [], base) },
    onRetry: () => { void store.retryDocument(source.id) },
    onDiscard: () => store.discardDocumentDraft(source.id),
    onRewrite: (selection) => { store.requestRevision(source.id, { ...selection, unit: 'line' }) },
    onSelect: (selected) => { void beginComment(selected, 'line') },
  })
  const sourceRunner = (source: NonNullable<typeof page>, text: string) => (): void => {
    store.requestRevision(source.id, { text: source.title, start: 0, end: text.split('\n').length, unit: 'line', allowWrite: false })
  }
  const { id: viewerId, role: viewerRole } = resolveSpaceViewer(screen)
  const canManageSpace = viewerRole === 'owner' || viewerRole === 'admin'
  const workspaceNoticeId = useRef(0)
  const [workspaceNotice, setWorkspaceNotice] = useState<{ id: number; message: string; undo?: () => Promise<boolean> }>()
  const readingPage = destination === 'page'
  const management =
    destination === 'agent' ||
    destination === 'external' ||
    destination === 'help'
  const [centerCard, setCenterCard] = useState<string | null>(null)
  /** Calendar and gallery cards open centered; table, board, list and timeline cards open in the side peek. */
  const inspectCard = (id: string, kind: string): void => {
    if (kind === 'calendar' || kind === 'gallery') setCenterCard(id)
    else peekCard(id)
  }
  const openPage = (id: string): void => {
    setAgentTab('chat')
    setSearchOpen(false)
    store.show('page')
    setPanel(null)
    void store.selectPage(id)
    const target = activePages.find(item => item.id === id)
    if (target !== undefined) navigationTrail?.visit({
      id: `space:${target.spaceId}:page:${target.id}`,
      label: target.title,
      restore: async () => {
        await store.selectSpace(target.spaceId)
        activatePage(id)
      },
    })
  }
  const navigate = (next: SpaceDestination | 'project-management'): void => {
    store.cancelReferenceNavigation()
    if (next === 'search') { setSearchOpen(true); return }
    if (next === 'mounts') { store.show('settings-folders'); setPanel(null); return }
    if (next === 'project-management') { setProjectManagement(true); return }
    if ((next === 'members' || next === 'members-invite') && typeof document !== 'undefined') {
      const peopleNav = document.querySelector<HTMLElement>('[data-nav-panel="people"], [data-panel-id="people"], a[href="#/org"]')
      if (peopleNav !== null) {
        window.location.hash = next === 'members-invite' ? '#/org/invite' : '#/org'
        setPanel(null)
        return
      }
    }
    store.show(next)
    setPanel(null)
  }
  const createLandingItem = async (kind: SpaceLandingCreate): Promise<void> => {
    const template = kind === 'meeting'
      ? ['space.meetingAgenda', 'space.meetingNotes', 'space.meetingTodos'] as const
      : kind === 'plan' ? ['space.planGoals', 'space.planSteps'] as const : []
    const text = template.map(heading => `## ${t(heading)}`).join('\n\n')
    if (await store.createPage('content', kind === 'meeting' ? t('space.meetingPage') : kind === 'plan' ? t('space.planPage') : '',
      null, undefined, text)) store.show('page')
  }
  const destinationTitle =
    destination === 'reference' ? screen.contentReference?.title ?? t('reference.section') : destination === 'agent'
      ? t('agent.new')
      : destination === 'all' ? t('space.all') : destination === 'page'
        ? (page === undefined ? t('entry.home') : displayPageTitle(page.title, t('page.new')))
        : destination === 'home'
          ? t('entry.home')
          : destination === 'inbox'
            ? t('shell.inbox')
            : destination === 'tasks'
              ? t('task.overview')
              : destination === 'members'
                ? t('page.members')
                : destination === 'settings'
                  ? t('settings.heading')
                  : destination === 'trash'
                    ? t('trash.heading')
                    : destination === 'templates'
                      ? t('shell.templates')
                      : destination === 'external'
                        ? t('external.new')
                        : t('help.entry')
  const settingsOpen = destination === 'settings' || destination === 'settings-folders'
  const locked = snapshot === null && screen.signInNeeded === true
    && (settingsOpen || destination === 'members' || destination === 'members-invite')
  const spaceTitle = screen.spaces.find(space => space.id === screen.spaceId)?.title ?? t('space.label')
  const standardRecord = readingPage && page !== undefined && agent === undefined && page.kind !== 'task'
  const landingOpen = destination === 'home' || readingPage && page === undefined || destination === 'all'
    || destination === 'create'
    || destination === 'trash' || destination === 'members' || destination === 'members-invite' || settingsOpen
  // Deleting the only Space replaces the workspace with the creation wizard, which must keep the Undo offer.
  const undoWorkspaceNotice = workspaceNotice?.undo
  const notice = workspaceNotice !== undefined && <Toast key={workspaceNotice.id} text={workspaceNotice.message} holdMs={6000}
    {...undoWorkspaceNotice === undefined ? {} : { tone: 'success', actions: [{
      label: t('space.undo'),
      onClick: () => {
        setWorkspaceNotice(undefined)
        void undoWorkspaceNotice().then((restored) => {
          if (!restored) setWorkspaceNotice({ id: ++workspaceNoticeId.current, message: t('space.actionError') })
        })
      },
    }] as const }} onDone={() => { setWorkspaceNotice(undefined) }} />
  if (!creatingInitialSpace && screen.status === 'loading' && screen.spaces.length === 0) {
    return <><div className={css.loading} aria-busy="true" />{notice}</>
  }
  if (!creatingInitialSpace && screen.spaces.length === 0 && screen.error !== null) return <>
    <ErrorState title={t('space.loadFailed')} desc={spaceErrorText(screen.error, t, screen)} retryLabel={t('editor.retry')} onRetry={() => { void store.refresh() }} />
    {notice}
  </>
  if (screen.spaces.length === 0 || creatingInitialSpace) {
    return <section className={css.welcome}>
      <SpaceCreationWizard t={t} takenNames={screen.spaces.map(space => space.title)} createSpace={(name) => {
        setCreatingInitialSpace(true)
        return store.createSpaceRecord(name)
      }} saveIdentity={store.saveSpaceIdentity} onFinish={(destination) => { setCreatingInitialSpace(false); navigate(destination) }} />
      {notice}
    </section>
  }
  return (
    <div className={css.shell}>
      <div className={css.main} data-space-main="">
        {!landingOpen && page !== undefined && snapshot !== null && (readingPage || management)
          && <header className={css.toolbar} data-record={standardRecord ? isDatabase ? 'database' : 'page' : undefined} data-window-drag>
            <div className={css.toolbarActions}>
              {standardRecord && !isDatabase && <time className={landingCss.editDate} dateTime={page.updatedAt}>
                <IconClockOutlineRegular size={12} />{t('space.lastEdited', { date: new Date(page.updatedAt).toLocaleDateString(appLocale(), { dateStyle: 'medium' }) })}
              </time>}
              <CopyContentReference t={t} label={page.title} url={contentReferenceLink({ type: 'page', spaceId: snapshot.space.id, pageId: page.id })} />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void beginComment('page', 'page')
                }}
              >
                <IconNewChatOutlineRegular size={16} />
                {t('comment.action')}
                {comments.length === 0 ? '' : ` ${comments.length}`}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void store.loadRevisionHistory(page.id)
                  setPanel('share')
                }}
              >
                <IconShareOutlineRegular size={16} />
                {t('page.share')}
              </Button>
              <Menu compact dense listClassName={css.contextMenu}
                portal
                align="end"
                open={menuOpen}
                onClose={() => {
                  setMenuOpen(false)
                }}
                anchor={
                  <IconButton icon={IconEllipsisOutlineRegular} label={t('page.menu')} onClick={() => { setMenuOpen(value => !value) }} />
                }
                items={[
                  { id: 'favorite', label: page.favorite ? t('unfavorite') : t('favorite') },
                  { id: 'appearance', label: t('page.appearance') },
                  ...(standardRecord ? [{ id: 'cover', label: t('page.cover') }] : []),
                  { id: 'permissions', label: t('page.permissions') },
                  { id: 'history', label: t('revisions') },
                  { id: 'activity', label: t('agent.activity') },
                  { id: 'actions', label: t('page.actions') },
                  ...(parentablePageIds.includes(page.id) ? [{ id: 'task', label: t('task.child') }] : []),
                  ...(standardRecord && !isDatabase && page.kind === 'content' && page.bodyKind === 'prose' && !page.locked
                    && parentablePageIds.includes(page.id) ? [{ id: 'draft', label: t('page.draftInto') }] : []),
                  { id: 'duplicate', label: t('duplicate') },
                  { id: 'trash', label: t('trash'), danger: true },
                ]}
                onSelect={(id) => {
                  setMenuOpen(false)
                  if (id === 'favorite') void store.favorite(!page.favorite)
                  else if (id === 'task') void store.createPage('task', t('task.new'), page.id)
                  else if (id === 'draft') store.requestRevision(page.id, { text: page.title, start: 0, end: 0, unit: 'char', allowWrite: true })
                  else if (id === 'duplicate') void store.duplicate()
                  else if (id === 'trash') void store.trash()
                  else if (id === 'cover') { setAppearancePart('cover'); setPanel('appearance') }
                  // The remaining menu ids are exactly the panel ids, so the implicit else never runs.
                  else {
                    /* v8 ignore else */
                    if (
                      id === 'appearance' ||
                      id === 'permissions' ||
                      id === 'history' ||
                      id === 'activity' ||
                      id === 'actions'
                    ) {
                      if (id === 'appearance') setAppearancePart('page')
                      setPanel(id)
                    }
                  }
                }}
              />
            </div>
          </header>}
        {screen.error === null ? null : (
          <SpaceErrorBanner screen={screen} error={screen.error} t={t} dismiss={store.dismissError} />
        )}
        <div className={css.viewport} data-comments={panel === 'comments' && readingPage}>
          {destination === 'reference' && screen.contentReference != null ? <SpaceContentReference key={screen.contentReference.url} resolved={screen.contentReference} t={t} onOpen={openContentReference} /> : null}
          {destination === 'home' || readingPage && page === undefined
            ? <SpaceLanding key={screen.spaceId} snapshot={snapshot} t={t} onNavigate={navigate}
              onOpen={(id) => { if (openDocument?.(id) !== true) openPage(id) }}
              onBrowseFiles={openFiles} onCreate={createLandingItem} onCreateDatabase={store.createDatabaseDraft} /> : null}
          {destination === 'tasks' && <section className={css.homeSheet}>
            <HomeTasks key={screen.spaceId} screen={screen} actions={store} t={t} onOpen={openPage} onOpenSession={openSession}
              requestNativeReview={requestNativeReview} useResource={useResource} />
          </section>}
          {destination === 'create' && <SpaceCreationWizard t={t} takenNames={screen.spaces.map(space => space.title)} createSpace={store.createSpaceRecord} saveIdentity={store.saveSpaceIdentity} onCancel={() => { navigate('home') }}
            onFinish={navigate} />}
          {searchOpen ? <SpaceSearch screen={screen} actions={store} t={t}
            onClose={() => { setSearchOpen(false) }} onOpen={openPage} /> : null}
          {destination === 'inbox' ? (
            <section className={css.homeSheet}>
              <h1>{t('shell.inbox')}</h1>
              <Inbox
                notices={snapshot?.notices ?? []}
                pages={activePages}
                t={t}
                onOpen={openPage}
                onRead={(archived) => {
                  void store.markInbox(archived)
                }}
              />
            </section>
          ) : null}
          {destination === 'templates' ? (
            <section className={css.homeSheet}>
              <Templates docs={docs} spaceId={screen.spaceId} actorId={viewerId ?? 'owner'} t={t} onOpen={openPage}
                items={activePages.filter(
                  item => item.tags.includes('template') || item.organizationRole === 'collection',
                )} />
            </section>
          ) : null}
          {destination === 'all' && <SpaceList spaces={screen.spaces} currentId={screen.spaceId} actions={store} t={t}
            canRestore={canManageSpace || screen.spaceId === null && screen.actorId === null} onLifecycleStart={() => { setWorkspaceNotice(undefined) }} onCreate={() => { navigate('create') }} onOpen={(id) => { void store.selectSpace(id).then(() => { store.show('home') }) }}
            onSettings={(id) => { void store.selectSpace(id).then(() => { navigate('settings') }) }} />}
          {locked && <section className={landingCss.content}>
            <EmptyState illustration="locked" title={t('space.unavailableTitle')} body={t('space.unavailableBody')} />
          </section>}
          {settingsOpen && !locked && <section className={landingCss.content}>
            <SpaceLandingHeading title={t('settings.heading')} subtitle={snapshot?.space.title} />
            {snapshot === null && screen.status === 'loading'
              ? <div role="status" aria-busy="true">{t('space.loading')}</div>
              : <SpaceSettings key={`${screen.spaceId}:${destination}`} initialTab={destination === 'settings-folders' ? 'folders' : 'general'}
                folderCount={activeMounts.length} space={snapshot?.space} actions={store} t={t} canManage={canManageSpace}
                onOpenMembers={() => { navigate('members') }} onBrowseFiles={() => { openFiles?.() }}
                onLifecycleStart={() => { setWorkspaceNotice(undefined) }}
                onExit={(undo, message) => {
                  setWorkspaceNotice({ id: ++workspaceNoticeId.current, message, undo })
                  store.show('all')
                }} folders={<MountForm load={loadDirectories} pick={pickDirectory} store={store} t={t} canManage={canManageSpace}
                  mounts={activeMounts} />} />}
          </section>}
          {destination === 'members' && docs !== undefined && canManageSpace && screen.spaceId !== null
            && <AccessRequests port={docs} spaceId={screen.spaceId} actorId={viewerId ?? 'owner'} t={t}
              nameOf={id => snapshot?.principals.find(person => person.id === id)?.displayName ?? id} />}
          {(destination === 'members' || destination === 'members-invite') && !locked && <SpaceMembers key={`${screen.spaceId}:${destination}`}
            onBack={() => { navigate('home') }} initialInvite={destination === 'members-invite'} store={store} t={t} name={screen.memberName} error={screen.error === null ? null : spaceErrorText(screen.error, t, screen)}
            spaceId={screen.spaceId} startSso={startSso} useResource={useResource} saveDescription={saveMemberDescription}
            spaceTitle={spaceTitle}
            viewerRole={viewerRole} viewerId={viewerId} credentialIds={(snapshot?.credentials ?? []).map(item => item.principalId)}
            members={(snapshot?.members ?? []).map((member) => {
              const credential = snapshot?.credentials.find(item => item.principalId === member.principalId)
              const principal = snapshot?.principals.find(person => person.id === member.principalId)
              const email = principal?.email ?? credential?.email
              return { ...member,
                name: principal?.displayName ?? formatUiPrimitiveText('unnamed.member', undefined, t('space.label')),
                human: principal?.kind === 'account' || principal?.kind === 'local-user',
                ...(email === undefined ? {} : { email }),
                ...(principal?.handle === undefined ? {} : { handle: principal.handle }),
                ...(principal?.avatarUrl === undefined ? {} : { avatarUrl: principal.avatarUrl }),
                ...(principal?.providers === undefined ? {} : { providers: principal.providers }),
                ...(credential?.inviteToken === undefined ? {} : { inviteToken: credential.inviteToken }),
                ...(credential?.pendingInvitation === undefined ? {} : { pendingInvitation: credential.pendingInvitation }),
              }
            })} />}
          {destination === 'trash' && <SpaceTrash pages={snapshotPages} actions={store} t={t}
            canPurge={viewerRole === 'owner'} onBack={() => { navigate('home') }} />}
          {page !== undefined && snapshot !== null && (readingPage || management) ? (
            <article
              className={`${css.sheet} ${isDatabase || page.fullWidth ? css.full : ''} ${page.smallText ? css.small : ''}`}
              data-record={standardRecord ? isDatabase ? 'database' : 'page' : undefined}
            >
              {agent !== undefined || page.cover === null ? null : (
                <div
                  className={css.cover}
                  style={
                    page.cover.startsWith('http') || page.cover.startsWith('data:')
                      ? { backgroundImage: `url(${page.cover})` }
                      : undefined
                  }
                >
                  {page.cover.startsWith('http') || page.cover.startsWith('data:') ? null : page.cover}
                </div>
              )}
              <div className={css.pageHeading}>
                <Menu compact dense listClassName={css.contextMenu}
                  portal
                  open={panel === 'appearance'}
                  onClose={() => { setPanel(null) }}
                  anchor={<div className={css.headingTools}>
                    {agent === undefined ? (
                      <button
                        type="button"
                        className={css.pageIcon}
                        aria-label={t('page.icon')}
                        onClick={() => {
                          setAppearancePart('icon')
                          setPanel('appearance')
                        }}
                      >
                        {page.icon !== null ? <SpaceIconValue value={page.icon} size={32} /> :
                          (page.kind === 'task' ? (
                            <IconChecklistOutlineRegular size={20} />
                          ) : isDatabase ? (
                            <IconDatabaseOutlineRegular size={20} />
                          ) : page.kind === 'organization' ? (
                            <IconFolderOpenOutlineRegular size={20} />
                          ) : (
                            <IconDeliverDocRegular size={20} />
                          ))}
                      </button>
                    ) : (
                      <button type="button" className={css.pageIcon} aria-label={t('page.icon')}
                        onClick={() => { setAppearancePart('icon'); setPanel('appearance') }}>
                        <Avatar avatar={agent.avatar} name={agent.name}
                          src={agent.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined} />
                      </button>
                    )}
                    {agent === undefined && (!standardRecord || (!isDatabase && page.kind === 'content'
                      && page.cover === null && !page.locked
                      && parentablePageIds.includes(page.id))) ? <Button size="sm" variant="ghost" onClick={() => {
                        setAppearancePart('cover')
                        setPanel('appearance')
                      }}><IconBrowseOutlineRegular size={16} />{t('page.cover')}</Button> : null}
                  </div>}
                >
                  {agent === undefined ? <PageAppearance
                    key={`${page.id}:${appearancePart}`} page={page} part={appearancePart} t={t} store={store}
                  /> : <SpaceIconPicker value={agent.avatar.kind === 'emoji' ? agent.avatar.value : null} t={t}
                    onUpload={() => { avatarUpload.current?.click() }} onChange={(value) => {
                      void store.saveAgent({ agentId: agent.id, avatar: value === null ? { kind: 'monogram' } : { kind: 'emoji', value } })
                      setPanel(null)
                    }} />}
                  <input ref={avatarUpload} type="file" accept="image/*" className={css.hiddenInput} aria-label={t('agent.image')}
                    onChange={(event) => { const file = event.target.files?.[0]
                      if (file && agent) { void readImage(file, store, agent); setPanel(null) }
                      event.target.value = ''
                    }} />
                </Menu>
                <SpacePageTitle key={`title:${page.id}`} title={page.title} draft={screen.titleDrafts[page.id]}
                  label={t('title.placeholder')} className={css.title} t={t}
                  onDraft={(title, expected) =>{  store.updateTitleDraft(page.id, title, expected) }}
                  onSave={(title, expected) => store.renamePage(page.id, title, expected)}
                  onDiscard={() =>{  store.discardTitleDraft(page.id) }} />
                {isDatabase && <div className={css.databaseCommands}>
                  <Button variant="ghost" size="sm" icon={<IconSettingsOutlineRegular size={16} />}
                    onClick={() => { setPanel('database') }}>{t('space.propertyCount', { count: databaseProperties.length })}</Button>
                  <Button size="sm" variant="primary" icon={<IconPlusOutlineRegular size={16} />}
                    onClick={() => { void store.addRow(t('database.untitled')) }}>{t('database.row')}</Button>
                </div>}
              </div>
              {databaseDescription !== undefined && <p className={css.databaseDescription}>{databaseDescription}</p>}
              {agent !== undefined || isDatabase ? null : <SpacePageAttributes key={`properties:${page.id}`} page={page} snapshot={snapshot}
                actions={store} cellDrafts={screen.cellDrafts} avatars={screen.avatars} t={t} onOpen={openPage} />}
              {agent === undefined ? null : (
                <>
                  <div className={css.agentTabs} role="tablist">
                    {(['chat', 'activity', 'settings'] as const).map(tab => (
                      <Button
                        key={tab}
                        size="sm"
                        role="tab"
                        aria-selected={agentTab === tab}
                        onClick={() => { setAgentTab(tab) }}
                      >
                        {tab === 'chat' ? <IconNewChatOutlineRegular size={16} /> : tab === 'activity'
                          ? <IconClockOutlineRegular size={16} /> : <IconSettingsOutlineRegular size={16} />}
                        {agentTabLabel(tab, t)}
                      </Button>
                    ))}
                  </div>
                  {agentTab === 'settings' ? (
                    <>
                      <AgentFields
                        key={agent.id}

                        loadPermissionPresets={loadPermissionPresets}
                        models={models}
                        modelError={modelError}
                        modelLoading={modelLoading}
                        onReloadModels={reloadModels}
                        pages={activePages}
                        rootPageIds={parentablePageIds}
                        workSet={
                          snapshot.workSets
                            .filter(item => item.aiMemberId === agent.id && item.runId === null && item.sessionId === null
                              && item.authorizedBy === (screen.actorId ?? 'owner'))
                            .sort((a, b) => b.revision - a.revision)[0]
                        }
                        agent={agent}
                        t={t}
                        nameField={<AgentNameField agent={agent} actorId={screen.actorId ?? 'owner'} drafts={screen.memberDrafts}
                          editable={viewerRole !== undefined && viewerRole !== 'guest'
                            && parentablePageIds.includes(agent.pageId)}
                          actions={store} t={t} />}
                        onSave={input => store.saveAgent({ agentId: agent.id, ...input })}

                        onWork={(patch) => {
                          void store.saveWorkSet(patch)
                        }}
                        onSpawn={(name) => {
                          void store.spawnAgent(agent.id, name)
                        }}
                        agents={snapshotAgents}
                        onSend={(targetId, text) => {
                          void store.sendAgent(agent.id, targetId, text)
                        }}
                      />
                      <details className={css.settingsSection}>
                        <summary>{t('page.properties')}</summary>
                        <SpacePageAttributes page={page} snapshot={snapshot} actions={store}
                          cellDrafts={screen.cellDrafts} avatars={screen.avatars}
                          t={t} onOpen={openPage} />
                      </details>
                    </>
                  ) : null}
                  {agentTab !== 'settings' ? <SpaceAgentWorkspace key={`${agent.id}:${agentTab}`}
                    agent={agent} snapshot={snapshot} actions={store} avatars={screen.avatars} t={t} activity={agentTab === 'activity'}
                    onOpenPage={openPage} onOpenSession={openSession}
                    bindings={screen.bindings.filter(binding => binding.agentId === agent.id)}
                    renderSlot={renderSlot} /> : null}
                </>
              )}

              {isDatabase ? (
                <SpaceDatabaseView
                  key={`database:${page.id}`}
                  pages={snapshotPages}
                  databaseId={page.id}
                  detailControls
                  {...(parentablePageIds.includes(page.id) ? { onDeleteView: store.deleteDatabaseView } : {})}
                  members={members}
                  cellDrafts={screen.cellDrafts}
                  onDiscardCell={store.discardCellDraft}
                  onCellDraft={store.updateCellDraft}
                  assignment={{ ...recordAssignees(snapshot),
                    avatars: screen.avatars, onAssign: store.assign, onExecute: store.prepareRecordRun }}
                  onTrashRow={store.trash}
                  canTrashRow={id => canManageSpace && parentablePageIds.includes(id)}
                  onRename={(id, title, expected) => store.renamePage(id, title, expected)}
                  titleDrafts={screen.titleDrafts}
                  onTitleDraft={store.updateTitleDraft}
                  onDiscardTitleDraft={store.discardTitleDraft}
                  values={propertyValues}
                  properties={databaseProperties}
                  dependencies={snapshot.dependencies}
                  views={snapshot.views}
                  viewRendererKinds={viewRendererKinds}
                  renderView={(view) => {
                    const viewRows = databaseRows(activePages, page.id)
                    return renderSlot('space.database.view', {
                      view,
                      properties: databaseProperties,
                      rows: viewRows,
                      values: rowValues(propertyValues, viewRows),
                      onOpen: (id) => { if (viewRows.some(row => row.id === id)) inspectCard(id, view.kind); else openPage(id) },
                      activity: view.kind === 'activity' ? {
                        spaceId: page.spaceId,
                        actorId: screen.actorId ?? 'owner',
                        members: teamMembers(snapshot),
                        actorKinds: Object.fromEntries(snapshot.principals.flatMap(principal => principal.kind === 'automation'
                          ? [] : [[principal.id, principal.kind === 'agent' ? 'agent' : 'human'] as const])),
                        avatars: screen.avatars,
                        onRetry: () => { void store.refresh() },
                        saveFilters: next => store.saveDatabaseView({ viewId: view.id, config: {
                          actions: [...next.actions],
                          actors: next.actors.kind === 'selected'
                            ? { kind: 'selected', memberIds: [...next.actors.memberIds] }
                            : { kind: next.actors.kind },
                        } }),
                      } : undefined,
                    }, { fallback: <div role="status">
                      <EmptyState compact illustration="missing" title={t('view.unavailableTitle')} body={t('view.unavailable')} />
                    </div> })
                  }}
                  selectedViewId={screen.selectedViewId}
                  t={t}
                  onSelectView={(id) => {
                    store.selectDatabaseView(id)
                  }}
                  onCreateView={(view) => {
                    return store.saveDatabaseView({
                      ...view,
                      ...(view.kind === 'activity' ? { config: { actions: [], actors: { kind: 'all' } } } : {}),
                      filterPropertyId: null,
                      filterEquals: null,
                      sortPropertyId: null,
                      groupPropertyId: null,
                    }, true)
                  }}
                  schemaRevision={snapshot.databases.find(item => item.pageId === page.id)?.revision ?? 0}
                  onSaveProperty={input => store.savePageProperty({ ...input, pageId: page.id, scope: 'database' })}
                  onRemoveProperty={(propertyId, expectedRevision) => store.removePageProperty({ pageId: page.id, scope: 'database', propertyId, expectedRevision })}
                  onAddRow={() => {
                    void store.addRow(t('database.untitled'))
                  }}
                  buttonAgents={snapshotAgents}
                  triggers={snapshot.triggers}
                  onConfigureButton={store.configurePropertyButton}
                  onButton={(pageId, propertyId) => {
                    void store.executePropertyButton(pageId, propertyId)
                  }}
                  onCell={(pageId, propertyId, text, expectedText) => store.setCell(pageId, propertyId, text, expectedText)}
                  onOpen={openPage}
                  onInspectRow={peekCard}
                  onInspectCenter={(id) => { setCenterCard(id) }}
                  onView={(patch) => {
                    void store.saveDatabaseView(patch)
                  }}
                />
              ) : null}
              {agent !== undefined ? null : (
                <div className={css.document}>
                  {isDatabase ? <p className={css.sectionLabel}>{t('database.description')}</p> : null}
                  {page.bodyKind === 'external' ? (
                    <div className={css.sourceBar}>
                      <a href={revision?.externalUri ?? undefined} target="_blank" rel="noreferrer">
                        {t('external.source')}
                      </a>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          void store.refreshExternal()
                        }}
                      >
                        {t('external.refresh')}
                      </Button>
                    </div>
                  ) : null}
                  {screen.body?.kind === 'bytes' ? (
                    <FileBody
                      title={page.title}
                      mediaType={screen.body.mediaType}
                      data={screen.body.data}
                      preview={screen.body.preview}
                      previewError={screen.body.previewError}
                      renderFactorySlot={renderFactorySlot}
                      downloadLabel={t('file.download')}
                      t={t}
                      onSelect={(nextUnit, text) => {
                        void beginComment(text, nextUnit)
                      }}
                    />
                  ) : null}
                  {screen.body?.kind === 'text' || (screen.body === null && screen.status === 'ready' && screen.error === null && page.kind === 'organization' && !isDatabase) ? (
                    screen.body?.kind === 'text' && screen.body.mediaType === 'text/markdown' && (page.bodyKind === 'file' || page.bodyKind === 'mount-file') ? (
                      <MarkdownFile reference={pageSourceReference} loadContentReferences={loadContentReferences} onOpenReference={openContentReference} key={`markdown-file:${page.id}`} pageId={page.id} revisionId={page.headRevisionId} title={page.title}
                        onRewrite={(selection) => { store.requestRevision(page.id, { ...selection, unit: 'char' }) }}
                        text={screen.body.text} draft={screen.documentDrafts[page.id]} t={t} locked={page.locked}
                        onChange={(text, base) => { void store.saveDocument(page.id, text, [], base) }}
                        onRetry={() => { void store.retryDocument(page.id) }}
                        onDiscard={() => store.discardDocumentDraft(page.id)}
                        onSelect={(text) => {
                          void beginComment(text, 'char')
                        }} />
                    ) : screen.body?.kind === 'text' && (isCode(screen.body.mediaType) || (
                      (page.bodyKind === 'file' || page.bodyKind === 'mount-file') &&
                      screen.body.mediaType !== 'text/csv' && screen.body.mediaType !== 'text/html'
                    )) ? (
                        <SpaceSourceEditor {...pageSourceEditorProps(page, screen.body.text)}
                          key={`source-editor:${page.id}`}
                          onRun={sourceRunner(page, screen.body.text)}
                        />
                      ) : screen.body?.kind === 'text' && screen.body.mediaType === 'text/csv' ? (
                        <CsvTable
                          key={`csv-table:${page.id}`}
                          text={screen.documentDrafts[page.id]?.text ?? screen.body.text}
                          revisionId={page.headRevisionId}
                          draft={screen.documentDrafts[page.id]}
                          locked={page.locked || page.bodyKind === 'external'}
                          onRetry={() => { void store.retryDocument(page.id) }}
                          onDiscard={() => store.discardDocumentDraft(page.id)}
                          t={t}
                          onSelect={(row, column, text) => {
                            void beginComment(`${row + 1}:${column + 1} ${text}`, 'cell')
                          }}
                          onCommit={(text, base) => store.saveDocument(page.id, text, [], base)}
                        />
                      ) : screen.body?.kind === 'text' && screen.body.mediaType === 'text/html' ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setHtmlSource(value => !value)
                            }}
                          >
                            {t('file.source')}
                          </Button>
                          {htmlSource ? (
                            <SpaceSourceEditor {...pageSourceEditorProps(page, screen.body.text)}
                              key={`source-editor:${page.id}`}
                            />
                          ) : (
                            <iframe className={css.preview} sandbox="" title={page.title} srcDoc={screen.body.text} />
                          )}
                        </>
                      ) : revision?.bodyOmitted === true ? (
                        // An editor over an unread body would save the page as empty.
                        <p role="status">{t('page.loadingBody')}</p>
                      ) : (
                        <SpaceDocumentEditor
                          key={`document-editor:${page.id}`}
                          loadContentReferences={loadContentReferences} onOpenReference={openContentReference}
                          reference={pageSourceReference}
                          pageId={page.id}
                          revisionId={revision?.id ?? page.headRevisionId}
                          text={screen.body?.kind === 'text' ? screen.body.text : ''}
                          blocks={revision?.blocks ?? []}
                          draft={screen.documentDrafts[page.id]}
                          resources={screen.resources}
                          projectReferences={activeMounts.map(mount => ({
                            label: mount.label ?? t('project.root'), url: projectLink(snapshot.space.id, mount.id),
                          }))}
                          projectDirectories={screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]?.directories}
                          onBrowseProject={store.reloadProjectDirectory}
                          onOpenProject={(reference) => {
                            if (reference.spaceId !== screen.spaceId) return
                            openFiles?.()
                            if (reference.kind === 'directory' || reference.path === '') {
                              void store.browseProject(reference.mountId, reference.path)
                            } else {
                              void store.browseProject(reference.mountId, reference.path.split('/').slice(0, -1).join('/'))
                              void store.openProjectFile(reference.mountId, reference.path)
                            }
                          }}
                          onUpload={store.uploadResource}
                          onRewrite={(selection) => { store.requestRevision(page.id, selection) }}
                          colors={snapshot.blockStyles}
                          onColor={(id, color, backgroundColor) => { void store.colorBlock(id, color, backgroundColor) }}
                          onCreatePage={(kind, title, requestId) => store.createLinkedPage(page.id, title, requestId,
                            kind === 'page' ? undefined : { viewName: t('view.table'), properties: [
                              { name: t('property.type.status'), type: 'select' }, { name: t('due'), type: 'date' },
                            ] })}
                          locked={page.locked || page.bodyKind === 'external'}
                          t={t}
                          onChange={(text, blocks, base) => {
                            void store.saveDocument(page.id, text, blocks, base)
                          }}
                          onRetry={() => {
                            void store.retryDocument(page.id)
                          }}
                          onDiscard={() => store.discardDocumentDraft(page.id)}
                          commentAnchors={comments.filter(comment => comment.parentId === null)}
                          activeCommentId={activeCommentId}
                          pendingCommentSelection={panel === 'comments' && activeCommentId === null ? commentContext?.selection : null}
                          onOpenComment={openComment}
                          onComment={(text, blockId, selection) => { void beginComment(blockId || text, 'block', selection) }}
                          renderEmbed={(block, onChange) => (
                            <SpaceDocumentBlock key={`${screen.actorId}:${block.id}`} loadContentReferences={loadContentReferences}
                              onLoadSource={(sourcePageId) => { void store.loadPageBody(sourcePageId) }}
                              resolveContentReference={resolveAuthorizedReference} referenceRevisions={referenceRevisions}
                              referenceDetails={referenceDetails} onOpenReference={openContentReference}
                              referenceIdentities={snapshotAgents.map(member => ({ pageId: member.pageId, sessionId: member.sessionId,
                                name: member.name, responsibility: member.duty, icon: member.avatar.kind === 'emoji' ? member.avatar.value : null,
                                avatarUrl: member.avatar.kind === 'image' ? screen.avatars[member.avatar.blobId] : undefined }))}
                              block={block}
                              resources={screen.resources}
                              onUpload={store.uploadResource}
                              onCreatePage={(kind, title, requestId) => store.createLinkedPage(page.id, title, requestId,
                                kind === 'page' ? undefined : { viewName: t('view.table'), properties: [] })}
                              onChange={onChange}
                              pages={snapshotPages}
                              agents={snapshotAgents}
                              revisions={snapshot.revisions}
                              locked={page.locked}
                              t={t}
                              onOpen={openPage}
                              onRun={(id) => {
                                void store.startRun(id)
                              }}
                            />
                          )}
                        />
                      )
                  ) : null}
                </div>
              )}
              {docs === undefined ? null : <BlockAuthors port={docs} pageId={page.id} actorId={screen.actorId ?? 'owner'} t={t}
                nameOf={id => snapshot.principals.find(person => person.id === id)?.displayName ?? id} />}
              {docs === undefined || viewerRole !== 'guest' || screen.actorId === null ? null
                : <RequestAccess port={docs} spaceId={page.spaceId} pageId={page.id} actorId={screen.actorId} t={t} />}
              <SpaceBacklinks key={page.id} groups={links} t={t} openContentReference={openContentReference}
                pageId={page.id} spaceId={page.spaceId} actorId={screen.actorId ?? 'owner'} useResource={useResource}
                onRetry={() => { void store.refresh() }} />
            </article>
          ) : null}
          {readingPage && page !== undefined && snapshot !== null && commentContext?.pageId === page.id ? <SpaceComments
            key={`${snapshot.space.id}:${commentActor}:${page.id}`} open={panel === 'comments'} context={commentContext} comments={comments}
            authors={snapshot.principals.map((person) => {
              const agent = snapshot.agents.find(item => item.id === person.id)
              return { id: person.id, name: person.displayName, avatar: agent?.avatar,
                src: agent?.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined }
            })}
            agentAuthors={commentAgentAuthors(snapshot, screen.avatars)}
            actorId={commentActor}
            canComment={snapshot.commentablePageIds.includes(page.id)}
            canModerate={snapshot.members.some(member => member.principalId === commentActor
              && (['owner', 'admin'] as readonly string[]).includes(member.role))}
            activeId={activeCommentId} actions={store} pages={snapshot.pages} t={t}
            onSelect={openComment} onOpenPage={openPage} onClose={() => { setPanel(null) }} onNew={() => { void beginComment('page', 'page') }} /> : null}
        </div>
      </div>
      <Modal open={centerCard !== null} onClose={() => { setCenterCard(null) }} title={t('database.rowName')}
        closeLabel={t('confirm.cancel')} className={css.modal ?? ''}>
        {centerCard === null || screen.spaceId === null ? null : <SpaceCardPeek id={spaceCardPeekId({ spaceId: screen.spaceId,
          actorId: screen.actorId, pageId: centerCard })} useSpace={useSpace} actions={store} t={t} openPage={openPage}
        closePeek={() => { setCenterCard(null) }} />}
      </Modal>
      <Modal
        open={management}
        onClose={() => {
          store.show('page')
        }}
        title={destinationTitle}
        closeLabel={t('confirm.cancel')}
        className={destination === 'agent' ? css.agentCreateDialog ?? ''
          : css.modal ?? ''}
        contentClassName={css.panel ?? ''}
      >
        {destination === 'agent' ? (
          <AgentCreate
            models={models}
            error={modelError}
            loading={modelLoading}
            onReloadModels={reloadModels}
            t={t}
            onCreate={async (name, modelId, instructions) => {
              const saved = await store.saveAgent({
                name,
                modelId,
                instructions,
                duty: '',
                avatar: { kind: 'monogram' },
              })
              if (saved) {
                store.show('page')
                setAgentTab('chat')
              }
            }}
          />
        ) : null}
        {destination === 'external' ? (
          <form
            className={css.agent}
            onSubmit={(event) => {
              event.preventDefault()
              void store.createExternalPage(externalTitle, externalUri).then(() => {
                store.show('page')
              })
            }}
          >
            <Input
              aria-label={t('external.title')}
              placeholder={t('external.title')}
              value={externalTitle}
              onChange={(event) => {
                setExternalTitle(event.target.value)
              }}
              required
            />
            <Input
              aria-label={t('external.uri')}
              placeholder={t('external.uri')}
              type="url"
              value={externalUri}
              onChange={(event) => {
                setExternalUri(event.target.value)
              }}
              required
            />
            <Button size="sm" variant="secondary" type="submit">{t('create.action')}</Button>
          </form>
        ) : null}
        {destination === 'help' ? <p>{t('help')}</p> : null}
      </Modal>
      {page !== undefined && snapshot !== null && panel === 'database' && <Sheet open title={t('page.properties')}
        description={t('database.schemaDescription')} closeLabel={t('confirm.cancel')} onClose={() => { setPanel(null) }}>
        <SpacePageAttributes key={`properties:${page.id}`} page={page} snapshot={snapshot}
          actions={store} cellDrafts={screen.cellDrafts} avatars={screen.avatars} t={t} onOpen={openPage} schemaOnly />
        <details className={css.schemaAdvanced}>
          <summary>{t('database.schemaAdvanced')}</summary>
          <div className={css.settingsFields}>
            <TriggerForm
              agents={snapshot.agents}
              properties={databaseProperties}
              t={t}
              onAdd={(propertyId, agentId) => {
                void store.addAutomation(propertyId, agentId)
              }}
            />
            <Input
              aria-label={t('database.viewName')}
              value={viewName}
              onChange={(event) => {
                setViewName(event.target.value)
              }}
            />
            <Button size="sm" variant="secondary"
              disabled={viewName.trim() === ''}
              onClick={() => {
                store.selectDatabaseView(null)
                void store.saveDatabaseView({
                  name: viewName,
                  kind: selectedView?.kind ?? 'table',
                  filterPropertyId: null,
                  filterEquals: null,
                  sortPropertyId: null,
                  groupPropertyId: null,
                })
                setViewName('')
              }}
            >
              {t('database.saveView')}
            </Button>
          </div>
        </details>
      </Sheet>}
      {page === undefined || snapshot === null ? null : (
        <Modal
          open={panel !== null && panel !== 'appearance' && panel !== 'comments' && panel !== 'database'}
          onClose={() => {
            store.closeRevisionHistory()
            setPanel(null)
          }}
          title={
            panel === 'share'
              ? t('page.share')
              : panel === 'history'
                ? t('revisions')
                : panel === 'comments'
                  ? t('comment.action')
                  : panel === 'activity'
                    ? t('agent.activity')
                    : panel === 'appearance'
                      ? t('page.appearance')
                      : panel === 'permissions'
                        ? t('page.permissions')
                        : panel === 'actions'
                          ? t('page.actions')
                          : t('page.properties')
          }
          closeLabel={t('confirm.cancel')}
          placement={panel === 'share' || panel === 'history' ? 'end' : 'center'}
          {...(panel === 'share' ? { footer: <Button size="sm" variant="primary" onClick={() => { setPanel(null) }}>
            {t('space.shareDone')}
          </Button> } : {})}
          {...(panel === 'share' ? { description: page.title } : panel === 'history' && screen.revisionHistory?.pageId === page.id
            ? { description: t(screen.revisionHistory.items.length === 1 ? 'space.revisionCount.one' : 'space.revisionCount',
              { count: screen.revisionHistory.items.length }) } : {})}
          className={panel === 'history' ? landingCss.historyDrawer ?? '' : panel === 'share' ? '' : css.managementModal ?? ''}
          contentClassName={css.managementPanel ?? ''}
        >
          {panel === 'share' ? (
            <>
              {canRequestPublicLink ? <SpacePublicLink key={`${page.id}:${screen.referenceAccessVersion}`}
                audience={audience} spaceName={snapshot.space.title} revisionId={page.headRevisionId} title={page.title}
                hasDraft={screen.documentDrafts[page.id] !== undefined || screen.titleDrafts[page.id] !== undefined}
                actions={publicLinkActions} t={t} /> : null}
              <details className={managementCss.sharingNamed} open={canRequestPublicLink ? undefined : true}>
                <summary>{t('space.namedSharing')}</summary>
                <ShareForm
                  key={page.id}
                  pageId={page.id}
                  people={[
                    ...snapshot.agents.map(item => ({ id: item.id, name: item.name })),
                    ...snapshot.members.map(item => ({
                      id: item.principalId,
                      name: snapshot.principals.find(principal => principal.id === item.principalId)?.displayName
                        ?? item.principalId.slice(0, 8),
                    })),
                  ]}
                  revisions={screen.revisionHistory?.pageId === page.id ? screen.revisionHistory.items : []}
                  revisionHistory={screen.revisionHistory}
                  onLoadRevisions={() => { void store.loadRevisionHistory(page.id, screen.revisionHistory?.nextBeforeSequence ?? null) }}
                  t={t}
                  onShare={(level, granteeId, pinRevisionId, expiresAt, previewId) =>
                    store.sharePage(level, granteeId, pinRevisionId, expiresAt, previewId)
                  }
                />
              </details>
            </>
          ) : null}
          {panel === 'permissions' ? (
            <div className={css.settingsFields}>
              {' '}
              <ManagementField label={t('shell.audience')} icon={<IconShareOutlineRegular size={16} />}>
                <SpaceValuePicker label={t('shell.audience')} locked={false} t={t}
                  value={audience}
                  options={(['space', 'private', 'team'] as const).map(id => ({ id, label: t(`audience.${id}`), icon: <IconShareOutlineRegular /> }))}
                  onSelect={(next) => { void store.setAudience(next) }} />
              </ManagementField>
              <ManagementField label={t('acl')} icon={<IconShareOutlineRegular size={16} />}>
                <SpaceValuePicker label={t('acl')} value={page.aclMode} locked={false} t={t}
                  options={(['inherit', 'restrict'] as const).map(id => ({ id, label: t(`acl.${id}`), icon: <IconShareOutlineRegular /> }))}
                  onSelect={(next) => { void store.setAcl(next) }} />
              </ManagementField>
              {snapshot.agents.map((item) => {
                const granted =
                  snapshot.grants.some(grant => grant.pageId === page.id && grant.agentId === item.id)
                return (
                  <Button
                    key={item.id}
                    size="sm"
                    onClick={() => {
                      void (granted ? store.revoke(item.id) : store.grant(item.id))
                    }}
                  >
                    {granted ? t('revoke', { name: item.name }) : t('grant', { name: item.name })}
                  </Button>
                )
              })}
            </div>
          ) : null}
          {panel === 'history' ? <SpaceRevisionHistory pageId={page.id} history={screen.revisionHistory} actions={store} t={t} /> : null}
          {panel === 'actions' ? (
            <div className={css.settingsFields}>
              {' '}
              <Button
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(page.id)
                }}
              >
                {t('page.copy')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  const draft = screen.documentDrafts[page.id]
                  const blocks = draft?.blocks ?? revision?.blocks ?? []
                  downloadText(`${page.title}.md`, page.bodyKind === 'prose' && blocks.length > 0
                    ? documentMarkdown(blocks) : draft?.text ?? (screen.body?.kind === 'text' ? screen.body.text : page.title))
                }}
              >
                {t('page.export')}
              </Button>
              <SpaceValuePicker label={t('page.parent')} value={page.parentId ?? ''} locked={false} t={t}
                options={snapshot.pages.filter(item => item.id !== page.id).map(item => ({
                  id: item.id, label: item.title, icon: <IconDeliverDocRegular />,
                }))}
                onSelect={(parentId) => { void store.nest(page.id, parentId) }} />
              <input
                ref={pageUpload}
                className={css.hiddenInput}
                aria-label={t('page.upload')}
                type="file"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file !== undefined) void store.uploadFile(file)
                  event.target.value = ''
                }}
              />
              <Button size="sm" variant="ghost" onClick={() => { pageUpload.current?.click() }}>
                <IconFolderOpenOutlineRegular size={16} />{t('page.upload')}
              </Button>
              <Button
                size="sm"
                disabled={page.bodyKind !== 'prose'}
                onClick={() => {
                  void store.convert(page.mediaType === 'text/markdown' ? 'text/plain' : 'text/markdown')
                }}
              >
                {t('page.convert')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  const link = snapshot.references.find(item => item.fromPageId === page.id)
                  if (link !== undefined) void store.uncite(link.id)
                }}
              >
                {t('page.uncite')}
              </Button>
              <SpaceValuePicker label={t('page.crossTarget')} value={copyTarget} locked={false} t={t}
                options={screen.spaces.filter(item => item.id !== page.spaceId).map(item => ({
                  id: item.id, label: item.title, icon: <IconFolderOpenOutlineRegular />,
                }))} onSelect={setCopyTarget} />
              <Button
                size="sm"
                disabled={copyTarget === ''}
                onClick={() => {
                  void store.copyAcross(copyTarget, null)
                }}
              >
                {t('page.cross')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  void store.deleteOriginal(null)
                }}
              >
                {t('page.original')}
              </Button>
              <Button
                size="sm"
                aria-label={`${t('page.menu')} ${t('trash')}`}
                onClick={() => {
                  void store.trash()
                }}
              >
                {t('trash')}
              </Button>
            </div>
          ) : null}
          {panel === 'activity' ? (
            <div className={css.settingsFields}>
              {' '}
              <h2>{t('teams.activity')}</h2>
              {snapshot.conflicts
                .filter(conflict => conflict.pageId === page.id && conflict.status === 'open')
                .map(conflict => (
                  <div key={conflict.id} className={css.actions}>
                    <Button
                      size="sm"
                      onClick={() => {
                        void store.resolve(conflict.id, 'keep')
                      }}
                    >
                      {t('conflict.keep')}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        void store.resolve(conflict.id, 'append')
                      }}
                    >
                      {t('conflict.append')}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        void store.resolve(conflict.id, 'copy')
                      }}
                    >
                      {t('conflict.copy')}
                    </Button>
                  </div>
                ))}
              <SpacePageActivity key={page.id} snapshot={snapshot} pageId={page.id}
                avatars={screen.avatars} t={t} openPage={openPage} />
              <h2>{t('citations')}</h2>
              {snapshot.citations
                .filter(item => item.pageId === page.id)
                .map(item => (
                  <p key={item.id}>{item.includedInPrompt ? t('citations') : item.purpose}</p>
                ))}

            </div>
          ) : null}
        </Modal>
      )}
      <Modal open={projectManagement} onClose={() => { setProjectManagement(false) }}
        title={t('project.references')} closeLabel={t('confirm.cancel')} className={css.modal ?? ''} contentClassName={css.panel ?? ''}>
        <MountForm load={loadDirectories} pick={pickDirectory} store={store} t={t} canManage={canManageSpace}
          mounts={(snapshot?.mounts ?? []).filter(mount => mount.status === 'active')} />
      </Modal>
      {notice}
      <SpaceExecutionOverlays screen={screen} actions={store} t={t} openPage={openPage} openSession={openSession}
        requestNativeReview={requestNativeReview} useResource={useResource} />
    </div>
  )
}


/**
 * Host record execution and confirmation in each surface that offers task actions.
 * @param props - current authorized state, shared commands, localized copy, and explicit navigation.
 * @returns the production composer and confirmation dialogs.
 */
export function SpaceExecutionOverlays({ screen, actions, t, openPage, openSession, requestNativeReview, useResource }:
Pick<SpaceInjected, 'actions' | 't' | 'openPage' | 'openSession'> & NativeReviewProps & { readonly screen: SpaceScreen }) {
  return <>
    {screen.executionPageId === null ? null : <SpaceTaskComposer key={screen.executionPageId} screen={screen} actions={actions} t={t}
      management={(() => {
        const snapshot = screen.snapshot
        const target = snapshot?.pages.find(item => item.id === screen.executionPageId)
        return target === undefined || snapshot === null ? null : <HomeTaskDetails page={target} screen={screen} snapshot={snapshot}
          actions={actions} t={t}
          onOpen={openPage} onOpenSession={openSession} requestNativeReview={requestNativeReview} useResource={useResource} />
      })()} />}
    <SpaceTaskExecution screen={screen} actions={actions} t={t} />
  </>
}

/**
 * The sidebar glyph.
 * @param props - requested size.
 * @returns the icon.
 */
export function SpaceIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconFolderOpenOutlineRegular size={size} />
}

function AgentCreate({ models, error, loading, onReloadModels, t, onCreate }: {
  readonly models: Awaited<ReturnType<SpaceInjected['loadModels']>> | null
  readonly error: string | null
  readonly loading: boolean
  readonly onReloadModels: () => Promise<void>
  readonly t: SpaceTranslate
  readonly onCreate: (name: string, modelId: string, instructions: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [modelId, setModelId] = useState('')
  const [instructions, setInstructions] = useState('')
  const [pending, setPending] = useState(false)
  const available = models?.groups.some(group => group.models.some(model => `${group.id}/${model.id}` === modelId)) ?? false
  return <form className={css.agentCreate} onSubmit={(event) => {
    event.preventDefault()
    if (pending || !available || name.trim() === '') return
    setPending(true)
    void onCreate(name.trim(), modelId, instructions).finally(() => { setPending(false) })
  }}>
    <label><span>{t('agent.createName')}</span>
      <Input autoFocus aria-label={t('agent.createName')} placeholder={t('agent.createName')} value={name}
        onChange={(event) => { setName(event.target.value) }} required />
    </label>
    <div className={css.agentCreateModel}><span>{t('agent.model')}</span>
      <AgentModelPicker models={models} error={error} loading={loading} value={modelId} t={t}
        onChange={setModelId} onRetry={onReloadModels} />
    </div>
    <label><span>{t('agent.instructions')}</span>
      <textarea aria-label={t('agent.instructions')} placeholder={t('agent.instructions')} value={instructions}
        onChange={(event) => { setInstructions(event.target.value) }} />
    </label>
    <Button type="submit" size="sm" variant="primary" disabled={pending || loading || !available || name.trim() === ''}>
      <IconAgentPresetOutlineRegular size={16} />{t('create.action')}
    </Button>
  </form>
}

/**
 * Select an available model from the current Host catalog.
 * @param props - catalog, loading state, localized labels, and selection operation.
 * @returns the model menu and recoverable catalog failures.
 */
export function AgentModelPicker({ models, error, loading, value, t, onChange, onRetry, unavailableLabel }: {
  readonly models: Awaited<ReturnType<SpaceInjected['loadModels']>> | null
  readonly error: string | null
  readonly loading: boolean
  readonly value: string
  readonly t: SpaceTranslate
  /** Localized label for a saved route absent from the loaded catalog. */
  readonly unavailableLabel?: string
  readonly onChange: (id: string) => void
  readonly onRetry: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const entries = models?.groups.flatMap(group => group.models.map(model => ({ id: `${group.id}/${model.id}`, name: model.name }))) ?? []
  const matches = models?.groups.map(group => ({ ...group, models: group.models.filter(model =>
    `${group.name} ${model.name} ${model.id}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) })) ?? []
  const failures = models?.failures ?? []
  return <div className={css.agentModel}>
    <Menu portal compact dense listClassName={css.contextMenu} open={open} onClose={() => { setOpen(false) }}
      anchor={<Button size="sm" variant="ghost" className={css.settingPicker} aria-label={t('agent.model')} onClick={() => { setQuery(''); setOpen(true) }}>
        <IconAgentPresetOutlineRegular size={16} />{entries.find(model => model.id === value)?.name ?? unavailableLabel ?? (value || t('agent.chooseModel'))}
        <IconChevronDownOutlineRegular size={14} />
      </Button>}>
      <div className={css.agentPicker} aria-busy={loading}>
        <Input autoFocus aria-label={t('agent.searchModels')} placeholder={t('agent.searchModels')} value={query}
          onChange={(event) => { setQuery(event.target.value) }} />
        {matches.filter(group => group.models.length > 0).map(group => <div key={group.id}>
          <p>{group.name}</p>
          {group.models.map(model => <button type="button" key={model.id} role="menuitemradio"
            aria-checked={value === `${group.id}/${model.id}`} onClick={() => { onChange(`${group.id}/${model.id}`); setOpen(false) }}>
            <span>{model.name}</span>{value === `${group.id}/${model.id}` ? <IconCheckOutlineRegular size={14} /> : null}
          </button>)}
        </div>)}
        {loading ? <span className={css.modelLoading} role="status" aria-label={t('agent.modelsLoading')}><StateDot state="ongoing" /></span>
          : matches.every(group => group.models.length === 0) ? <p>{t('agent.noModels')}</p> : null}
      </div>
    </Menu>
    {error === null && failures.length === 0 ? null : <ErrorBar>
      {error === null ? null : <span>{spaceErrorText(error, t)}</span>}
      {failures.map(failure => <span key={failure.id}>{t('agent.modelProviderFailed', { name: failure.name })}{spaceSaidText(failure.message, t)}</span>)}
      <Button size="sm" variant="ghost" disabled={loading} onClick={() => { void onRetry() }}>
        <IconRefreshOutlineRegular size={14} />{t('editor.retry')}
      </Button>
    </ErrorBar>}
  </div>
}

/**
 * Select one Host-configured execution permission preset.
 * @param props - saved preset, catalog loader, localized labels, and selection operation.
 * @returns the preset menu with catalog recovery.
 */
export function AgentPresetPicker({ value, t, load, onChange }: {
  value: string
  t: SpaceTranslate
  load: SpaceInjected['loadPermissionPresets']
  onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof load>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const reload = async (): Promise<void> => {
    const epoch = ++request.current
    setLoading(true)
    setError(null)
    try {
      const next = await load()
      if (epoch === request.current) setCatalog(next)
    } catch (failure) {
      if (epoch === request.current) {
        setCatalog(null)
        setError(spaceFailureText(failure, t))
      }
    } finally {
      if (epoch === request.current) setLoading(false)
    }
  }
  useEffect(() => { void reload(); return () => { ++request.current } }, [load])
  const choices = catalog?.defaultOptions ?? []
  const selected = choices.find(option => option.value === value)
  return <div className={css.agentModel}>
    <Menu portal compact dense listClassName={css.contextMenu} open={open} onClose={() => { setOpen(false) }}
      anchor={<Button size="sm" variant="ghost" className={css.settingPicker} aria-label={t('agent.preset')}
        onClick={() => { setOpen(true); setQuery(''); void reload() }}>
        <span>{selected?.name ?? t('db.unavailableValue')}</span><IconChevronDownOutlineRegular size={14} />
      </Button>}>
      <div className={css.agentPicker} aria-busy={loading}>
        <Input autoFocus value={query} aria-label={t('picker.search')} placeholder={t('picker.search')}
          onChange={(event) => { setQuery(event.target.value) }} />
        {choices.filter(option => `${option.name} ${option.description ?? ''}`.toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())).map(option => <button type="button" key={option.value}
          role="menuitemradio" aria-checked={option.value === value} disabled={loading}
          onClick={() => { onChange(option.value); setOpen(false) }}>
          <span><span>{option.name}</span>{option.description === undefined ? null : <small>{option.description}</small>}</span>
          {option.value === value ? <IconCheckOutlineRegular size={14} /> : null}
        </button>)}
        {loading ? <StateDot state="ongoing" /> : choices.length === 0 ? <p>{t('property.noOptions')}</p> : null}
      </div>
    </Menu>
    {error === null ? null : <ErrorBar>
      <span>{error}</span><Button size="sm" variant="ghost" disabled={loading} onClick={() => { void reload() }}>
        <IconRefreshOutlineRegular size={14} />{t('editor.retry')}
      </Button>
    </ErrorBar>}
  </div>
}


type FileBodyProps = {
  readonly title: string
  readonly mediaType: string
  readonly data: string
  readonly preview?: { readonly mediaType: string; readonly data: string } | undefined
  readonly previewError?: string | undefined
  readonly downloadLabel: string
  readonly t: SpaceTranslate
  readonly onSelect: (unit: 'rect' | 'page' | 'time', anchor: string, start: number, end: number) => void
} & PropsRenderFactories

function FileBody(props: FileBodyProps) {
  return (
    <div className={css.fileBody}>
      <div className={css.fileToolbar}>
        <span><FileTypeIcon path={props.title} size={20} />{props.title}</span>
        <a href={`data:${props.mediaType};base64,${props.data}`} download={props.title}>
          <IconDeliverDocRegular size={16} />{props.downloadLabel}
        </a>
      </div>
      <FilePreviewBody
        {...props}
        mediaType={props.preview?.mediaType ?? props.mediaType}
        data={props.preview?.data ?? props.data}
      />
      {props.previewError === undefined ? null : (
        <ErrorBar>
          {props.previewError}
        </ErrorBar>
      )}
    </div>
  )
}

function FilePreviewBody({ title, mediaType, data, t, onSelect, renderFactorySlot }: FileBodyProps) {
  const [duration, setDuration] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const decoded = useMemo(() => {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }, [data])
  const extension = title.split('.').at(-1)?.toLowerCase()
  const spreadsheet =
    extension === 'xlsx' || extension === 'xls'
      ? extension
      : mediaType.includes('spreadsheetml')
        ? 'xlsx'
        : mediaType === 'application/vnd.ms-excel'
          ? 'xls'
          : null
  if (spreadsheet !== null)
    return (
      <div className={css.spreadsheet}>
        {renderFactorySlot('document.spreadsheet', { data: decoded, format: spreadsheet })}
      </div>
    )
  const src = `data:${mediaType};base64,${data}`
  const bytes = decoded.byteLength
  if (mediaType === 'application/pdf') {
    return (
      <div>
        <iframe className={css.preview} title={title} src={src} />
        <details className={css.fileAnnotations}>
          <summary>{t('file.pdfText')}</summary>
          <label>{t('file.page')}
            <Input
              aria-label={t('file.page')}
              type="number"
              onBlur={(event) => {
                const pageNumber = Number(event.target.value)
                if (pageNumber > 0) onSelect('page', String(pageNumber), pageNumber, pageNumber)
              }}
            />
          </label>
          <textarea
            aria-label={t('file.pdfText')}
            placeholder={t('file.pdfText')}
            onBlur={(event) => {
              if (event.target.value !== '') onSelect('page', event.target.value, 0, event.target.value.length)
            }}
          />
        </details>
      </div>
    )
  }
  if (mediaType.startsWith('image/') || mediaType.includes('svg')) {
    return (
      <div className={css.imagePreview}>
        <Button size="sm" variant="ghost" onClick={() => { setExpanded(true) }}>
          <IconBrowseOutlineRegular size={16} />{t('editor.imageExpand')}
        </Button>
        <RectSelect
          label={t('file.rect')}
          onSelect={(anchor, start, end) => {
            onSelect('rect', anchor, start, end)
          }}
        >
          <img alt={t('file.rect')} src={src} draggable={false} />
        </RectSelect>
        <Modal open={expanded} title={title} closeLabel={t('confirm.cancel')} onClose={() => { setExpanded(false) }}
          className={css.imageDialog ?? ''}>
          <img src={src} alt={title} />
        </Modal>
      </div>
    )
  }
  if (mediaType.startsWith('audio/') || mediaType.startsWith('video/')) {
    const Tag = mediaType.startsWith('audio/') ? 'audio' : 'video'
    return (
      <div className={css.mediaPreview}>
        <Tag
          controls
          src={src}
          onLoadedMetadata={(event) => {
            const seconds = event.currentTarget.duration
            setDuration(Number.isFinite(seconds) ? seconds : 0)
          }}
        />
        <input
          aria-label={t('file.time')}
          type="range"
          min={0}
          max={duration}
          step={0.01}
          disabled={duration <= 0}
          onChange={(event) => {
            const value = Number(event.target.value)
            onSelect('time', String(value), value, value)
          }}
        />
        {Tag === 'video' ? (
          <RectSelect
            label={t('file.rect')}
            onSelect={(anchor, start, end) => {
              onSelect('rect', anchor, start, end)
            }}
          >
            <video src={src} muted preload="metadata" aria-hidden="true" />
          </RectSelect>
        ) : null}
      </div>
    )
  }
  if (mediaType === 'text/html')
    return <iframe className={css.preview} sandbox="" title={title} srcDoc={decodeBase64(data)} />
  if (mediaType === 'text/csv' || mediaType.includes('csv')) return <CsvTable text={decodeBase64(data)} t={t} />
  return (
    <EmptyState compact illustration="docs" title={t('file.empty')} body={t('file.size', { bytes })} />
  )
}

/** Draws a rectangle over `children` (an image or a video frame) and reports it in percent of the surface. */
function RectSelect({
  label,
  children,
  onSelect,
}: {
  readonly label: string
  readonly children: ReactNode
  readonly onSelect: (anchor: string, start: number, end: number) => void
}) {
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null)
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  return (
    <div
      className={css.rectSelect}
      aria-label={label}
      onPointerDown={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const x = event.clientX - bounds.left
        const y = event.clientY - bounds.top
        setOrigin({ x, y })
        setBox({ x, y, w: 0, h: 0 })
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (origin === null) return
        const bounds = event.currentTarget.getBoundingClientRect()
        const x = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left))
        const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top))
        setBox({
          x: Math.min(x, origin.x),
          y: Math.min(y, origin.y),
          w: Math.abs(x - origin.x),
          h: Math.abs(y - origin.y),
        })
      }}
      onPointerUp={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        if (box !== null && bounds.width > 0 && bounds.height > 0 && box.w > 0 && box.h > 0) {
          const x = (box.x / bounds.width) * 100
          const y = (box.y / bounds.height) * 100
          const width = (box.w / bounds.width) * 100
          const height = (box.h / bounds.height) * 100
          onSelect(
            `${x.toFixed(1)},${y.toFixed(1)},${width.toFixed(1)},${height.toFixed(1)}`,
            Math.round(y),
            Math.round(y + height),
          )
        }
        setOrigin(null)
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={() => {
        setOrigin(null)
      }}
    >
      {children}
      {box === null ? null : (
        <span className={css.selectionRect} style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />
      )}
    </div>
  )
}

function MarkdownFile(props: SpaceSourceEditorProps & { readonly onOpenReference: (url: string) => Promise<void> }) {
  const [source, setSource] = useState(false)
  const [referenceError, setReferenceError] = useState<string | null>(null)
  return <div onClickCapture={(event) => {
    const anchor = (event.target as Element).closest('a')
    const url = anchor?.getAttribute('href') ?? ''
    if (parseContentReferenceLink(url) === null) return
    event.preventDefault(); event.stopPropagation()
    void props.onOpenReference(url).catch((error: unknown) => { setReferenceError(spaceFailureText(error, props.t)) })
  }}>
    {referenceError === null ? null : <ErrorBar>{referenceError}</ErrorBar>}
    <Button size="sm" variant="ghost" onClick={() => { setSource(value => !value) }}>
      <IconDeliverDocRegular size={16} />{props.t(source ? 'file.preview' : 'file.source')}
    </Button>
    {source ? null : <MarkdownText text={props.draft?.text ?? props.text} labels={{
      code: { copyLabel: props.t('markdown.copy'), copiedLabel: props.t('markdown.copied') },
      footnotes: props.t('markdown.footnotes'),
    }} />}
    <div hidden={!source}><SpaceSourceEditor {...props} selectionUnit="char" /></div>
    {!source && props.draft?.status === 'error' ? <div role="alert" className={css.sourceStatus}>
      <span>{props.draft.error}</span>
      <Button size="sm" variant="ghost" onClick={props.onRetry}>{props.t('editor.retry')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { setSource(true) }}>{props.t('file.source')}</Button>
    </div> : null}
  </div>
}

function PageAppearance({ page, part, t, store }: {
  readonly page: PageRecord & { id: string }
  readonly part: 'icon' | 'cover' | 'page'
  readonly t: SpaceTranslate
  readonly store: SpaceActions
}) {
  const upload = useRef<HTMLInputElement>(null)
  return <div className={css.appearancePopover}>
    <strong>{t(part === 'icon' ? 'page.icon' : part === 'cover' ? 'page.cover' : 'page.appearance')}</strong>
    {part === 'icon' ? <SpaceIconPicker value={page.icon} t={t}
      onChange={(icon) => { void store.appearance({ icon }) }} /> : part === 'cover' ? <>
      <label className={css.appearanceField}>
        <span>{t('external.uri')}</span>
        <Input autoFocus type="url" aria-label={t('page.cover')} defaultValue={page.cover ?? ''} onBlur={(event) => {
          void store.appearance({ cover: event.target.value || null })
        }} />
      </label>
      <input ref={upload} className={css.hiddenInput} type="file" accept="image/*" aria-label={t('cover.upload')}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file !== undefined) readCover(file, (data) => { void store.appearance({ cover: data }) })
          event.target.value = ''
        }} />
      <Button size="sm" variant="ghost" onClick={() => { upload.current?.click() }}>
        <IconFolderOpenOutlineRegular size={16} />{t('cover.upload')}
      </Button>
      {page.cover === null ? null : <Button size="sm" variant="ghost" onClick={() => {
        void store.appearance({ cover: null })
      }}>{t('page.removeCover')}</Button>}
    </> : <>
      <div className={css.appearanceSetting}><span>{t('page.lock')}</span>
        <Switch checked={page.locked} label={t('page.lock')} onChange={(locked) => { void store.appearance({ locked }) }} />
      </div>
      <div className={css.appearanceSetting}><span>{t('page.full')}</span>
        <Switch checked={page.fullWidth} label={t('page.full')} onChange={(fullWidth) => { void store.appearance({ fullWidth }) }} />
      </div>
      <div className={css.appearanceSetting}><span>{t('page.small')}</span>
        <Switch checked={page.smallText} label={t('page.small')} onChange={(smallText) => { void store.appearance({ smallText }) }} />
      </div>
      <label className={css.appearanceField}>
        <span>{t('tags')}</span>
        <Input aria-label={t('tags')} defaultValue={page.tags.join(' ')} onBlur={(event) => {
          void store.setTags(event.target.value.split(/[\s,]+/).filter(tag => tag !== ''))
        }} />
      </label>
    </>}
  </div>
}

function CsvTable({ text, revisionId, draft, locked = false, onCommit, onSelect, onRetry, onDiscard, t }: {
  readonly text: string
  readonly revisionId?: string
  readonly draft?: SpaceDocumentDraft | undefined
  readonly locked?: boolean
  readonly onCommit?: (text: string, base: string) => Promise<boolean>
  readonly onSelect?: (row: number, column: number, text: string, offset: number) => void
  readonly onRetry?: () => void
  readonly onDiscard?: () => Promise<void>
  readonly t: SpaceTranslate
}) {
  const [reset, setReset] = useState(0)
  const rows = Papa.parse<string[]>(text, { skipEmptyLines: true }).data
  return <>
    <div className={css.table} key={reset}>
      {rows.map((row, rowIndex) => <div key={rowIndex} className={css.row}>
        {row.map((cell, column) => <CsvCell
          key={column}
          value={cell}
          label={t('editor.cell', { row: rowIndex + 1, column: column + 1 })}
          locked={locked || onCommit === undefined || revisionId === undefined}
          onSelect={() => {
            const offset = rows.slice(0, rowIndex).reduce((count, line) => count + line.length, 0) + column
            onSelect?.(rowIndex, column, cell, offset)
          }}
          onBegin={() => {
            // The cell retains this file and revision until its edit commits or is discarded.
            const baseRows = rows
            const base = revisionId
            return (value) => {
              if (base === undefined || onCommit === undefined) return Promise.resolve(false)
              const next = baseRows.map((line, index) => index === rowIndex
                ? line.map((item, itemColumn) => itemColumn === column ? value : item)
                : line)
              return onCommit(Papa.unparse(next), base)
            }
          }}
        />)}
      </div>)}
    </div>
    {draft === undefined ? null : <div role="status" className={css.sourceStatus}>
      {draft.status === 'saving' ? t('editor.saving') : draft.status === 'confirmation' ? t('editor.confirmation') : <>
        <span>{draft.error}</span>
        <Button size="sm" variant="ghost" onClick={onRetry}>{t('editor.retry')}</Button>
        <Button size="sm" variant="ghost" onClick={() => {
          void onDiscard?.().then(() => { setReset(value => value + 1) })
        }}>{t('editor.restoreServer')}</Button>
      </>}
    </div>}
  </>
}

function CsvCell({ value, label, locked, onSelect, onBegin }: {
  readonly value: string
  readonly label: string
  readonly locked: boolean
  readonly onSelect: () => void
  readonly onBegin: () => (value: string) => Promise<boolean>
}) {
  const [local, setLocal] = useState<{ value: string; commit: (value: string) => Promise<boolean> } | null>(null)
  return <input aria-label={label} readOnly={locked} value={local?.value ?? value}
    onFocus={() => {
      onSelect()
      if (!locked && local === null) setLocal({ value, commit: onBegin() })
    }}
    onChange={(event) => {
      const next = event.target.value
      setLocal(current => ({ value: next, commit: current?.commit ?? onBegin() }))
    }}
    onBlur={() => {
      if (local === null) return
      if (local.value === value) { setLocal(null); return }
      const submitted = local
      void submitted.commit(submitted.value).then((accepted) => {
        if (accepted) setLocal(current => current === submitted ? null : current)
      })
    }}
  />
}

function decodeBase64(data: string): string {
  const binary = atob(data)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function Inbox({
  notices,
  pages,
  t,
  onOpen,
  onRead,
}: {
  readonly notices: readonly {
    id: string
    pageId: string
    kind: 'mention' | 'comment' | 'assignment' | 'update'
    summary: string
    readAt: string | null
    archivedAt: string | null
  }[]
  readonly pages: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onOpen: (id: string) => void
  readonly onRead: (archived: boolean) => void
}) {
  const [kind, setKind] = useState<'all' | 'mention' | 'comment' | 'assignment' | 'update'>('all')
  const visible = notices.filter(notice => notice.archivedAt === null && (kind === 'all' || notice.kind === kind))
  return (
    <>
      <div className={css.viewTabs}>
        {(['all', 'mention', 'comment', 'assignment', 'update'] as const).map(item => (
          <Button
            key={item}
            size="sm"
            aria-pressed={kind === item}
            onClick={() => {
              setKind(item)
            }}
          >
            {t(`inbox.${item}`)}
          </Button>
        ))}
      </div>
      <div className={css.actions}>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onRead(false)
          }}
        >
          {t('shell.read')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onRead(true)
          }}
        >
          {t('shell.archiveInbox')}
        </Button>
      </div>
      {visible.length === 0 ? kind !== 'all' && notices.some(notice => notice.archivedAt === null) ? (
        <EmptyState illustration="search-none" title={t('inbox.emptyKind')} body={t('inbox.emptyKindBody')}
          action={<Button size="md" variant="secondary" onClick={() => { setKind('all') }}>{t('inbox.showAll')}</Button>} />
      ) : <EmptyState illustration="inbox-zero" title={t('inbox.empty')} body={t('inbox.emptyBody')} /> : (
        visible.map(notice => (
          <button
            key={notice.id}
            type="button"
            className={css.inboxRow}
            onClick={() => {
              onOpen(notice.pageId)
            }}
          >
            <span className={notice.readAt === null ? css.unreadDot : css.readDot} />
            <span>
              <span className={css.inboxTitle}>
                {pages.find(page => page.id === notice.pageId)?.title ?? t(`inbox.${notice.kind}`)}
              </span>
              <span className={css.note}>{notice.summary}</span>
            </span>
          </button>
        ))
      )}
    </>
  )
}

function ShareForm({
  pageId,
  people,
  revisions,
  revisionHistory,
  onLoadRevisions,
  t,
  onShare,
}: {
  readonly pageId: string
  readonly people: readonly { id: string; name: string }[]
  readonly revisions: readonly { id: string; pageId: string; sequence: number }[]
  readonly revisionHistory: import('./store.ts').SpaceRevisionHistory | null | undefined
  readonly onLoadRevisions: () => void
  readonly t: SpaceTranslate
  readonly onShare: (
    level: 'interact' | 'edit' | 'full',
    granteeId: string,
    pinRevisionId: string | null,
    expiresAt: string | null,
    previewId: string | null,
  ) => Promise<void>
}) {
  const [person, setPerson] = useState(people[0]?.id ?? '')
  const [level, setLevel] = useState<'interact' | 'edit' | 'full'>('interact')
  const [pin, setPin] = useState('')
  const [expiry, setExpiry] = useState('')
  return (
    <form
      className={css.managementFields}
      onSubmit={(event) => {
        event.preventDefault()
        void onShare(
          level,
          person,
          pin === '' ? null : pin,
          expiry === '' ? null : new Date(expiry).toISOString(),
          null,
        )
      }}
    >
      <ManagementField label={t('share.person')} icon={<IconAgentPresetOutlineRegular size={16} />}>
        <SpaceValuePicker label={t('share.person')} value={person} locked={false} t={t}
          options={[...new Map(people.map(item => [item.id, item])).values()].map(item => ({
            id: item.id, label: item.name, icon: <IconAgentPresetOutlineRegular />,
          }))} onSelect={setPerson} />
      </ManagementField>
      <ManagementField label={t('share.level')} icon={<IconShareOutlineRegular size={16} />}>
        <SpaceValuePicker label={t('share.level')} value={level} locked={false} t={t}
          options={(['interact', 'edit', 'full'] as const).map(id => ({
            id, label: t(`share.${id}`), icon: <IconShareOutlineRegular />,
          }))} onSelect={setLevel} />
      </ManagementField>
      <ManagementField label={t('share.pin')} icon={<IconClockOutlineRegular size={16} />}>
        <SpaceValuePicker label={t('share.pin')} value={pin} locked={false} t={t}
          options={[{ id: '', label: t('share.pin'), icon: <IconClockOutlineRegular /> },
            ...revisions.filter(item => item.pageId === pageId).map(item => ({
              id: item.id, label: String(item.sequence), icon: <IconClockOutlineRegular />,
            }))]} onSelect={setPin} />
        {revisionHistory?.loading === true ? <StateDot state="ongoing" /> : null}
        {revisionHistory?.error == null ? null : <ErrorBar>{revisionHistory.error}
          <Button size="sm" variant="ghost" onClick={onLoadRevisions}>{t('editor.retry')}</Button></ErrorBar>}
        {revisionHistory?.nextBeforeSequence == null ? null : <Button size="sm" variant="ghost"
          disabled={revisionHistory.loading} onClick={onLoadRevisions}>{t('history.more')}</Button>}
      </ManagementField>
      <ManagementField label={t('share.expiry')} icon={<IconClockOutlineRegular size={16} />}>
        <Input
          aria-label={t('share.expiry')}
          type="datetime-local"
          value={expiry}
          onChange={(event) => {
            setExpiry(event.target.value)
          }}
        />
      </ManagementField>
      <Button variant="secondary" type="submit" size="sm">
        {t('share.save')}
      </Button>
    </form>
  )
}

type WorkSetValue = Parameters<SpaceActions['saveWorkSet']>[0]
/**
 * Select readable pages or identities from the current authorized directory.
 * @param props - localized label, current ids, available choices, and immediate change callback.
 * @returns the shared anchored searchable multi-select.
 */
export function PageSetPicker({ label, value, pages, t, kind = 'page', onChange }: {
  readonly kind?: 'page' | 'person'
  readonly label: string
  readonly value: readonly string[]
  readonly pages: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onChange: (ids: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const choices = [...pages, ...value.filter(id => !pages.some(page => page.id === id))
    .map(id => ({ id, title: t('db.unavailableValue') }))]
  const matching = choices.filter(page => page.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <Menu portal compact dense listClassName={css.contextMenu} open={open} onClose={() => { setOpen(false) }}
    anchor={<PropertyPill variant={value.length === 0 ? 'add' : 'value'} label={label} placeholder={t('db.none')} aria-expanded={open}
      icon={kind === 'page' ? <IconDeliverDocRegular size={16} /> : <IconAgentPresetOutlineRegular size={16} />}
      {...{ 'aria-haspopup': 'dialog' }} onClick={() => { setOpen(!open); setQuery('') }}>
      {value.length === 0 ? null : <span className={css.pageSetTags}>
        {value.map(id => <span className={css.pageSetTag} key={id}>
          {pages.find(page => page.id === id)?.title ?? t('db.unavailableValue')}
        </span>)}
      </span>}
    </PropertyPill>}
  >
    <div className={css.pageSetMenu} role="dialog" aria-label={label}>
      <Input autoFocus value={query} aria-label={t('picker.search')} placeholder={t('picker.search')}
        onChange={(event) => { setQuery(event.target.value) }} />
      <div className={css.pageSetChoices}>
        {matching.map(page => <label key={page.id} className={css.pageSetChoice}>
          <input type="checkbox" checked={value.includes(page.id)} onChange={(event) => {
            onChange(event.target.checked ? [...value, page.id] : value.filter(id => id !== page.id))
          }} />
          {kind === 'page' ? <IconDeliverDocRegular size={16} /> : <IconAgentPresetOutlineRegular size={16} />}<span>{page.title}</span>
        </label>)}
        {matching.length === 0 ? <p>{t('property.noOptions')}</p> : null}
      </div>
    </div>
  </Menu>
}

function WorkSetForm({
  t,
  toolPreset,
  value,
  pages,
  rootPageIds,
  onSave,
}: {
  readonly t: SpaceTranslate
  readonly toolPreset: string
  readonly value: WorkSetValue | undefined
  readonly pages: readonly { id: string; title: string; parentId: string | null }[]
  readonly rootPageIds: readonly string[]
  readonly onSave: (patch: WorkSetValue) => void
}) {
  const [draft, setDraft] = useState<WorkSetValue>(
    () =>
      value ?? {
        executionRootPageId: null,
        readablePageIds: [],
        writablePageIds: [],
        searchRootIds: [],
        includeChildren: true,
        followReferences: false,
        toolPreset,
        maxTokens: null,
        instruction: null,
      },
  )
  const change = (patch: Partial<WorkSetValue>): void => {
    const next = { ...draft, ...patch, toolPreset }
    setDraft(next)
    onSave(next)
  }
  return <div className={css.managementFields}>
    <ManagementField label={t('execution.root')} icon={<IconFolderOpenOutlineRegular size={16} />}>
      <SpaceValuePicker t={t} label={t('execution.root')} value={draft.executionRootPageId ?? ''} locked={false}
        options={[{ id: '', label: t('execution.rootExplicit'), icon: null }, ...pages.filter(page => rootPageIds.includes(page.id))
          .map(page => ({ id: page.id, label: spacePagePath(pages, page.id), icon: <IconFolderOpenOutlineRegular size={16} /> }))]}
        onSelect={(value) => { change({ executionRootPageId: value || null }) }} />
      <small>{t('execution.rootHint')}</small>
    </ManagementField>
    {(['readablePageIds', 'writablePageIds', 'searchRootIds'] as const).map((key) => {
      const label = t(key === 'readablePageIds' ? 'work.readable' : key === 'writablePageIds' ? 'work.writable' : 'work.roots')
      return <ManagementField key={key} label={label} icon={<IconFolderOpenOutlineRegular size={16} />}>
        <PageSetPicker label={label} value={draft[key]} pages={pages} t={t} onChange={(ids) => { change({ [key]: ids }) }} />
      </ManagementField>
    })}
    <ManagementField label={t('work.include')} icon={<IconFolderOpenOutlineRegular size={16} />}>
      <Switch className={css.settingSwitch} label={t('work.include')} checked={draft.includeChildren}
        onChange={(includeChildren) => { change({ includeChildren }) }} />
    </ManagementField>
    <ManagementField label={t('work.follow')} icon={<IconShareOutlineRegular size={16} />}>
      <Switch className={css.settingSwitch} label={t('work.follow')} checked={draft.followReferences}
        onChange={(followReferences) => { change({ followReferences }) }} />
    </ManagementField>
    <ManagementField label={t('work.tokens')} icon={<IconSettingsOutlineRegular size={16} />}>
      <input className={css.agentInlineInput} aria-label={t('work.tokens')} type="number" min={1}
        value={draft.maxTokens ?? ''} onChange={(event) => {
          setDraft({ ...draft, maxTokens: event.target.value === '' ? null : Number(event.target.value) })
        }} onBlur={() => { onSave({ ...draft, toolPreset }) }} />
    </ManagementField>
    <ManagementField label={t('work.instruction')} icon={<IconDeliverDocRegular size={16} />}>
      <textarea className={css.agentInlineInput} aria-label={t('work.instruction')} rows={2}
        value={draft.instruction ?? ''} onChange={(event) => { setDraft({ ...draft, instruction: event.target.value || null }) }}
        onBlur={() => { onSave({ ...draft, toolPreset }) }} />
    </ManagementField>
  </div>
}

function Templates({ docs, spaceId, actorId, items, t, onOpen }: {
  readonly docs: SpaceInjected['docs']
  readonly spaceId: string | null
  readonly actorId: string
  readonly items: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onOpen: (id: string) => void
}) {
  const library = docs === undefined || spaceId === null ? null
    : <TemplateLibrary port={docs} spaceId={spaceId} actorId={actorId} onOpen={onOpen} t={t} listedElsewhere={items.length > 0} />
  if (items.length > 0) return <>{library}<SectionList label={t('shell.templates')} items={items} onOpen={onOpen} /></>
  return library ?? <>
    <SectionList label={t('shell.templates')} items={items} onOpen={onOpen} />
    <EmptyState illustration="docs" title={t('docs.templates.none')} body={t('docs.templates.emptyBody')} />
  </>
}

function SectionList({
  label,
  items,
  onOpen,
}: {
  readonly label: string
  readonly items: readonly { id: string; title: string }[]
  readonly onOpen: (id: string) => void
}) {
  return (
    <section className={css.pageList}>
      <h2>{label}</h2>
      {items.map((item, index) => (
        <button
          key={`${label}:${item.id}:${index}`}
          type="button"
          className={css.pageButton}
          aria-label={`${label} ${item.title}`}
          onClick={() => {
            onOpen(item.id)
          }}
        >
          <IconDeliverDocRegular size={16} /><span>{item.title}</span>
        </button>
      ))}
    </section>
  )
}

function isCode(mediaType: string): boolean {
  return (
    mediaType.includes('javascript') ||
    mediaType.includes('typescript') ||
    mediaType.includes('python') ||
    mediaType.includes('json') ||
    mediaType.startsWith('text/x-') ||
    mediaType.includes('xml') ||
    mediaType.includes('yaml') ||
    mediaType.includes('shell') ||
    mediaType.includes('css')
  )
}

function agentTabLabel(tab: 'chat' | 'activity' | 'settings', t: SpaceTranslate): string {
  if (tab === 'chat') return t('agent.chat')
  if (tab === 'activity') return t('agent.activity')
  return t('agent.settings')
}

function useAgentTextCommit(commit: (value: string) => void) {
  const composition = useRef<'active' | 'blurred' | null>(null)
  return {
    onCompositionStart: () => { composition.current = 'active' },
    onCompositionEnd: ({ currentTarget }: CompositionEvent<HTMLInputElement>) => {
      const deferred = composition.current === 'blurred'
      composition.current = null
      if (deferred) commit(currentTarget.value)
    },
    onBlur: ({ currentTarget }: FocusEvent<HTMLInputElement>) => {
      if (composition.current === null) commit(currentTarget.value)
      else composition.current = 'blurred'
    },
  }
}

function AgentNameField({ agent, actorId, drafts, editable, actions, t }: {
  readonly agent: AgentRecord & { id: string }
  readonly actorId: string
  readonly drafts: SpaceScreen['memberDrafts']
  readonly editable: boolean
  readonly actions: Pick<SpaceActions, 'saveAgent' | 'editMemberDraft' | 'beginMemberDraft' | 'finishMemberDraft'>
  readonly t: SpaceTranslate
}) {
  const { id: agentId, spaceId } = agent
  const key = JSON.stringify([spaceId, actorId, agentId])
  const draft = drafts[key]
  const value = draft?.changes.name ?? agent.name
  const failed = draft?.error != null
  const pending = (draft?.pending ?? 0) > 0
  const submitted = useRef(false)
  const baseline = { name: agent.name, duty: agent.duty }
  function save(raw: string): void {
    const name = raw.trim()
    if (!editable || pending || submitted.current || name === '' || draft === undefined) return
    if (name === agent.name) {
      actions.finishMemberDraft(key, { name: raw }, null)
      return
    }
    submitted.current = true
    const changes = { name }
    actions.editMemberDraft(key, changes, baseline)
    actions.beginMemberDraft(key)
    function settle(saved: boolean): void {
      submitted.current = false
      actions.finishMemberDraft(key, changes, saved ? null : t('editor.saveFailed'))
    }
    void actions.saveAgent({ agentId, ...changes, expectedName: draft.expectedName }, { actorId, spaceId })
      .then(settle, () => { settle(false) })
  }
  const commit = useAgentTextCommit((raw) => { if (!failed) save(raw) })
  return <>
    <ManagementField label={t('agent.createName')} icon={<IconAgentPresetOutlineRegular size={16} />}>
      <input className={css.agentInlineInput} aria-label={t('agent.createName')} aria-invalid={failed} value={value}
        readOnly={!editable || pending} {...commit}
        onChange={(event) => { actions.editMemberDraft(key, { name: event.target.value }, baseline) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposingKey(event)) event.currentTarget.blur()
        }} />
    </ManagementField>
    {failed && <ErrorBar>
      <span>{draft.error}</span>
      <Button size="sm" variant="ghost" disabled={!editable || pending || value.trim() === ''}
        onClick={() => { save(value) }}>{t('editor.retry')}</Button>
    </ErrorBar>}
  </>
}

function AgentFields({
  loadPermissionPresets,
  models,
  modelError,
  modelLoading,
  onReloadModels,
  pages,
  rootPageIds,
  workSet,
  agent,
  agents,
  t,
  nameField,
  onSave,
  onWork,
  onSpawn,
  onSend,
}: {
  readonly loadPermissionPresets: SpaceInjected['loadPermissionPresets']
  readonly pages: readonly { id: string; title: string; parentId: string | null }[]
  readonly rootPageIds: readonly string[]
  readonly workSet: WorkSetValue | undefined
  readonly models: Awaited<ReturnType<SpaceInjected['loadModels']>> | null
  readonly modelError: string | null
  readonly modelLoading: boolean
  readonly onReloadModels: () => Promise<void>
  readonly agent: AgentRecord & { id: string }
  readonly t: SpaceTranslate
  readonly nameField: ReactNode
  readonly onSave: (input: Partial<{
    name: string
    duty: string
    instructions: string
    modelId: string
    avatar: AgentRecord['avatar']
    toolPreset: string
    mayOwnTasks: boolean
    shareLevel: AgentRecord['shareLevel']
  }>) => Promise<boolean>
  readonly onWork: (patch: {
    readablePageIds: readonly string[]
    writablePageIds: readonly string[]
    searchRootIds: readonly string[]
    includeChildren: boolean
    followReferences: boolean
    toolPreset: string
    maxTokens: number | null
    instruction: string | null
  }) => void
  readonly onSpawn: (name: string) => void
  readonly agents: readonly { id: string; name: string }[]
  readonly onSend: (targetId: string, text: string) => void
}) {
  const [duty, setDuty] = useState(agent.duty)
  const [modelId, setModelId] = useState(agent.modelId)
  const [instructions, setInstructions] = useState(agent.instructions)
  const [toolPreset, setToolPreset] = useState(agent.toolPreset)
  const [mayOwnTasks, setMayOwnTasks] = useState(agent.mayOwnTasks)
  const [shareLevel, setShareLevel] = useState(agent.shareLevel)
  const [recipient, setRecipient] = useState('')
  const [message, setMessage] = useState('')
  const [childName, setChildName] = useState('')
  const latest = useRef(agent)
  useEffect(() => { latest.current = agent }, [agent])
  // Untouched instructions follow the stored ones, so leaving the field never writes an old text back.
  const instructionsEdited = useRef(false)
  useEffect(() => { if (!instructionsEdited.current) setInstructions(agent.instructions) }, [agent.instructions])
  const save = (patch: Parameters<typeof onSave>[0]): void => {
    void onSave(patch).then((saved) => {
      if (saved) return
      const current = latest.current
      if (patch.duty !== undefined) setDuty(value => value === patch.duty ? current.duty : value)
      if (patch.instructions !== undefined) setInstructions(value => value === patch.instructions ? current.instructions : value)
      if (patch.modelId !== undefined) setModelId(value => value === patch.modelId ? current.modelId : value)
      if (patch.toolPreset !== undefined) setToolPreset(value => value === patch.toolPreset ? current.toolPreset : value)
      if (patch.mayOwnTasks !== undefined) setMayOwnTasks(value => value === patch.mayOwnTasks ? current.mayOwnTasks : value)
      if (patch.shareLevel !== undefined) setShareLevel(value => value === patch.shareLevel ? current.shareLevel : value)
    })
  }
  const dutyCommit = useAgentTextCommit((value) => { if (value !== agent.duty) save({ duty: value }) })
  return <div className={css.agentSettings}>
    <div className={css.managementFields}>
      {nameField}
      <ManagementField label={t('agent.duty')} icon={<IconDeliverDocRegular size={16} />}>
        <input className={css.agentInlineInput} aria-label={t('agent.duty')} value={duty}
          onChange={(event) => { setDuty(event.target.value) }} {...dutyCommit} />
      </ManagementField>
      <ManagementField label={t('agent.model')} icon={<IconAgentPresetOutlineRegular size={16} />}>
        <AgentModelPicker models={models} error={modelError} loading={modelLoading} value={modelId} t={t}
          onChange={(next) => { setModelId(next); save({ modelId: next }) }} onRetry={onReloadModels} />
      </ManagementField>
      <ManagementField label={t('agent.preset')} icon={<IconSettingsOutlineRegular size={16} />}>
        <AgentPresetPicker value={toolPreset} t={t} load={loadPermissionPresets}
          onChange={(next) => { setToolPreset(next); save({ toolPreset: next }) }} />
      </ManagementField>
      <ManagementField label={t('agent.owner')} icon={<IconChecklistOutlineRegular size={16} />}>
        <Switch className={css.settingSwitch} checked={mayOwnTasks} label={t('agent.owner')} onChange={(next) => {
          setMayOwnTasks(next); save({ mayOwnTasks: next })
        }} />
      </ManagementField>
      <ManagementField label={t('agent.share')} icon={<IconShareOutlineRegular size={16} />}>
        <SpaceValuePicker label={t('agent.share')} value={shareLevel} locked={false} t={t}
          options={(['interact', 'edit', 'full'] as const).map(id => ({ id, label: t(`share.${id}`), icon: <IconShareOutlineRegular /> }))}
          onSelect={(id) => { setShareLevel(id); save({ shareLevel: id }) }} />
      </ManagementField>
      <ManagementField label={t('agent.instructions')} icon={<IconDeliverDocRegular size={16} />}>
        <textarea className={css.agentInlineInput} rows={3} aria-label={t('agent.instructions')} value={instructions}
          onChange={(event) => { instructionsEdited.current = true; setInstructions(event.target.value) }}
          onBlur={() => {
            if (!instructionsEdited.current) return
            instructionsEdited.current = false
            save({ instructions })
          }} />
      </ManagementField>
    </div>
    <details className={css.settingsSection}>
      <summary>{t('work.title')}</summary>
      <WorkSetForm t={t} toolPreset={toolPreset} pages={pages} rootPageIds={rootPageIds} value={workSet} onSave={onWork} />
    </details>
    <details className={css.settingsSection}>
      <summary>{t('agent.collaboration')}</summary>
      <div className={css.managementFields}>
        <ManagementField label={t('agent.childName')} icon={<IconAgentPresetOutlineRegular size={16} />}>
          <input className={css.agentInlineInput} aria-label={t('agent.childName')} value={childName}
            onChange={(event) => { setChildName(event.target.value) }} />
        </ManagementField>
        <div className={css.managementActions}>
          <Button size="sm" variant="ghost" disabled={childName.trim() === ''} onClick={() => { onSpawn(childName) }}>
            <IconAgentPresetOutlineRegular size={16} />{t('agent.spawn')}
          </Button>
        </div>
        <ManagementField label={t('agent.recipient')} icon={<IconNewChatOutlineRegular size={16} />}>
          <SpaceValuePicker label={t('agent.recipient')} value={recipient} locked={false} t={t}
            options={agents.filter(item => item.id !== agent.id).map(item => ({
              id: item.id, label: item.name, icon: <IconAgentPresetOutlineRegular />,
            }))} onSelect={setRecipient} />
        </ManagementField>
        <ManagementField label={t('agent.send')} icon={<IconNewChatOutlineRegular size={16} />}>
          <input className={css.agentInlineInput} aria-label={t('agent.send')} value={message}
            onChange={(event) => { setMessage(event.target.value) }} />
        </ManagementField>
        <div className={css.managementActions}>
          <Button size="sm" variant="ghost" disabled={recipient === '' || message.trim() === ''}
            onClick={() => { onSend(recipient, message) }}><IconNewChatOutlineRegular size={16} />{t('agent.send')}</Button>
        </div>
      </div>
    </details>
  </div>
}

function statusLabel(status: TaskStatus, t: SpaceTranslate): string {
  if (status === 'draft') return t('status.draft')
  if (status === 'queued') return t('status.queued')
  if (status === 'running') return t('status.running')
  if (status === 'waiting') return t('status.waiting')
  if (status === 'paused') return t('status.paused')
  if (status === 'failed') return t('status.failed')
  if (status === 'rework') return t('status.rework')
  if (status === 'review') return t('status.review')
  if (status === 'done') return t('status.done')
  return t('status.cancelled')
}

async function readImage(file: File, store: SpaceActions, agent: AgentRecord & { id: string }): Promise<void> {
  const data = await file.arrayBuffer()
  const bytes = new Uint8Array(data)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const blobId = await store.uploadAvatar(file.type || 'application/octet-stream', btoa(binary))
  if (blobId === null) return
  await store.saveAgent({ agentId: agent.id, avatar: { kind: 'image', blobId } })
}

/** Files cited in one assistant turn, with a line diff against the previous revision. */
export function TurnFiles({
  sessionId,
  turn,
  useSpace,
  openPage,
  actions,
}: PropsRuntime<'conversation.chat.turnTail'> & SpaceInjected) {
  const snapshot = useSpace(value => value).snapshot
  // The diff reads the cited revision and its predecessor, whose bodies a snapshot view leaves out.
  const cited = new Set(snapshot?.citations.filter(item => item.sessionId === sessionId).map(item => item.revisionId))
  const unread = snapshot?.revisions.filter(row => cited.has(row.id))
    .flatMap(row => [row, ...snapshot.revisions.filter(other => other.id === row.predecessorId)])
    .filter(row => row.bodyOmitted === true).map(row => row.id).join('\n') ?? ''
  useEffect(() => {
    if (unread !== '') void actions.loadRevisionBodies(unread.split('\n'))
  }, [actions, unread])
  if (snapshot === null) return null
  const start = turn.start?.seq
  const end = turn.end?.seq
  const citations = snapshot.citations.filter(
    item =>
      item.sessionId === sessionId &&
      item.includedInPrompt &&
      start !== undefined &&
      item.sessionSeq !== null &&
      item.sessionSeq >= start &&
      (end === undefined || item.sessionSeq <= end),
  )
  const chips = [
    ...new Map(
      citations.flatMap((item) => {
        if (item.pageId === null) return []
        const page = snapshot.pages.find(candidate => candidate.id === item.pageId)
        if (page === undefined) return []
        const current = snapshot.revisions.find(revision => revision.id === item.revisionId)
        const previous = current?.predecessorId == null
          ? undefined
          : snapshot.revisions.find(revision => revision.id === current.predecessorId)
        if (current?.bodyOmitted === true || previous?.bodyOmitted === true) return []
        return [
          [
            page.id,
            { id: page.id, title: page.title, diff: lineDiff(previous?.text ?? null, current?.text ?? null) },
          ] as const,
        ]
      }),
    ).values(),
  ]
  if (chips.length === 0) return null
  return (
    <div className={css.turnFiles}>
      {chips.map(chip => (
        <button
          key={chip.id}
          type="button"
          className={css.fileChip}
          onClick={() => {
            openPage(chip.id)
          }}
        >
          {chip.title} <span>{chip.diff}</span>
        </button>
      ))}
    </div>
  )
}

function lineDiff(before: string | null, after: string | null): string {
  const changes = diffLines(before ?? '', after ?? '')
  const added = changes.reduce((sum, change) => sum + (change.added ? change.count : 0), 0)
  const removed = changes.reduce((sum, change) => sum + (change.removed ? change.count : 0), 0)
  return `+${added} -${removed}`
}

function readCover(file: File, done: (data: string) => void): void {
  const reader = new FileReader()
  reader.onload = () => {
    done(reader.result as string)
  }
  reader.readAsDataURL(file)
}

function downloadText(name: string, text: string): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
  link.download = name
  link.click()
  URL.revokeObjectURL(link.href)
}

function MountForm({ store, t, mounts, load, pick, canManage }: {
  readonly store: SpaceActions
  readonly t: SpaceTranslate
  readonly mounts: readonly { id: string; label: string | null; directoryWorkspaceId: string; writerHost: string }[]
  readonly load: SpaceInjected['loadDirectories']
  readonly pick: SpaceInjected['pickDirectory']
  readonly canManage: boolean
}) {
  const [path, setPath] = useState('')
  const [syncResult, setSyncResult] = useState<boolean>()
  const [choices, setChoices] = useState<Awaited<ReturnType<typeof load>>>([])
  const [error, setError] = useState<{ message: string; detail?: string; catalog?: boolean } | null>(null)
  const form = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  const [detachId, setDetachId] = useState<string>()
  const detach = mounts.find(mount => mount.id === detachId)
  const folderName = (mount: typeof mounts[number]) =>
    formatReadableWorkspaceName(mount.label ?? undefined, {
      spaceTitle: choices.find(item => item.id === mount.directoryWorkspaceId)?.title,
      fallback: t('project.root'),
    })
  const folderPath = (path: string | undefined) => path !== undefined
    && /(?:^|[\\/])\.orsus[\\/]workspaces[\\/][^\\/]+[\\/]?$/iu.test(path) ? t('mount.managed') : path
  const unlinked = choices.filter(item => !mounts.some(mount => mount.directoryWorkspaceId === item.id))
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void load().then((value) => {
      if (!active) return
      setChoices(value)
      setError(current => current?.catalog === true ? null : current)
    }, (reason: unknown) => {
      if (active) setError({ message: reason instanceof Error ? reason.message : String(reason), catalog: true })
    })
    return () => { active = false }
  }, [load, reload])
  const browse = async (enteredPath?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const selected = await pick(enteredPath)
      if (selected === null || form.current === null) return
      const existing = mounts.find(mount => mount.directoryWorkspaceId === selected.id)
      if (existing !== undefined) {
        setError({ message: t('mount.alreadyLinked', { name: folderName(existing) }) })
        return
      }
      if (await store.mountDirectory(selected.id, selected.title)) {
        setPath('')
        setReload(value => value + 1)
      }
    } catch (reason) {
      setError({ message: reason instanceof Error ? reason.message : String(reason),
        ...reason instanceof Error && reason.cause instanceof Error ? { detail: reason.cause.message } : {} })
    } finally { setBusy(false) }
  }
  return <section ref={form} className={css.managementSection}>
    <div className={css.memberList}>
      {mounts.length === 0 && <EmptyState compact illustration="folder" title={t('space.noFolders')} body={t('mount.description')}
        {...canManage ? { hint: t('space.noFoldersHint'), action: <Button size="md" variant="primary" icon={<IconFolderOpenOutlineRegular size={16} />} disabled={busy}
          onClick={() => { void browse() }}>{t('mount.browse')}</Button> } : {}} />}
      {mounts.map(mount => <div key={mount.id} className={css.memberRow}>
        <IconFolderOpenOutlineRegular size={20} />
        <div className={css.memberName}><span>
          {folderName(mount)}
        </span>
        <small className={css.directoryPath}>{folderPath(choices.find(item => item.id === mount.directoryWorkspaceId)?.path)}</small>
        </div>
        <Button size="sm" variant="ghost" disabled={!canManage || busy} aria-label={`${t('mount.detach')} ${folderName(mount)}`}
          onClick={() => { setDetachId(mount.id) }}>{t('mount.detach')}</Button>
      </div>)}
    </div>
    {mounts.length > 0 && <Button size="sm" variant="ghost" disabled={!canManage || busy}
      icon={<IconRefreshOutlineRegular size={16} />} onClick={() => {
        setBusy(true)
        setSyncResult(undefined)
        void store.syncMountedFolders().then(setSyncResult, () => { setSyncResult(false) })
          .finally(() => { setBusy(false) })
      }}>{t('space.syncFolders')}</Button>}
    {syncResult !== undefined && <p className={css.note} role="status">{t(syncResult ? 'space.foldersSynced' : 'space.actionError')}</p>}
    <div className={landingCss.mountActions}>
      {mounts.length === 0 && canManage ? null : <Button variant="primary" type="button" icon={<IconFolderOpenOutlineRegular size={16} />}
        disabled={!canManage || busy} onClick={() => { void browse() }}>{t('mount.browse')}</Button>}
      {unlinked.length === 0 ? null : <div className={landingCss.mountExisting}>
        <SpaceValuePicker label={t('mount.existing')} value="" locked={busy || !canManage} t={t}
          options={unlinked.map(item => ({ id: item.id, label: `${formatReadableWorkspaceName(item.title, { fallback: t('project.root') })} · ${folderPath(item.path)}`, icon: <IconFolderOpenOutlineRegular /> }))}
          onSelect={(id) => {
            // The picker offers only these directories, so the filter always yields the chosen one.
            unlinked.filter(item => item.id === id).forEach((item) => {
              setBusy(true)
              setError(null)
              void store.mountDirectory(item.id, item.title)
                .catch((reason: unknown) => { setError({ message: reason instanceof Error ? reason.message : String(reason) }) })
                .finally(() => { setBusy(false) })
            })
          }} />
      </div>}
    </div>
    <details className={landingCss.mountManual}>
      <summary>{t('mount.manualPath')}</summary>
      <form className={landingCss.mountPath} onSubmit={(event) => {
        event.preventDefault()
        if (path.trim() && canManage && !busy) void browse(path.trim())
      }}>
        <label><span>{t('space.folderPath')}</span><Input value={path} onChange={(event) => { setPath(event.target.value) }}
          placeholder={t('space.folderExample')} disabled={!canManage || busy} /></label>
        <Button size="sm" variant="secondary" type="submit" disabled={!canManage || busy || !path.trim()}>{t('mount.add')}</Button>
      </form>
    </details>
    {detach !== undefined && <Modal open onClose={() => { if (!busy) setDetachId(undefined) }}
      title={t('space.detachConfirm', { name: folderName(detach) })}
      closeLabel={t('confirm.cancel')} description={t('space.detachBody')}
      footer={<><Button disabled={busy} onClick={() => { setDetachId(undefined) }}>{t('confirm.cancel')}</Button>
        <Button disabled={busy} variant="danger-solid" onClick={() => {
          setBusy(true)
          void store.unmount(detach.id).then(() => { setDetachId(undefined) }, () => {
            setError({ message: t('space.actionError') })
            setDetachId(undefined)
          }).finally(() => { setBusy(false) })
        }}>{t('mount.detach')}</Button></>} />}
    {error === null ? null : <ErrorBar resetKey={error.message} onDismiss={() => { setError(null) }}>
      <div>
        {spaceErrorText(error.message, t)}
        {error.detail !== undefined && <details><summary>{t('mount.details')}</summary>{error.detail}</details>}
      </div>
      {error.catalog === true && <Button size="sm" variant="ghost" onClick={() => { setReload(value => value + 1) }}>{t('editor.retry')}</Button>}
    </ErrorBar>}
  </section>
}

/**
 * Edit a task's stored lifecycle using the same review and cancellation prompts as the full task page.
 * @param props - the authorized task, native execution state, and Space actions.
 * @returns the current status and actions available to the viewer.
 */
export function TaskStatusField({ page, hasRun, actions, t }: {
  readonly page: PageRecord & { id: string }
  readonly hasRun: boolean
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  const status = page.status ?? 'draft'
  const [decision, setDecision] = useState<'done' | 'cancelled' | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const choices = TASK_STATUSES.filter(next => next === status
    || transitionTask(status, next, false) === 'ok' && (!hasRun || next !== 'done'))
  const change = async (next: TaskStatus): Promise<void> => {
    if (next === status) return
    if (next === 'done' || next === 'cancelled') { setReason(''); setDecision(next); return }
    setBusy(true)
    try {
      if (next === 'running' && !hasRun) setBlocked(!(await actions.prepareRecordRun(page.id)))
      else if (next === 'review') await actions.submitTask(page.id)
      else await actions.transition(page.id, next)
    } finally { setBusy(false) }
  }
  return <>
    <SpaceValuePicker label={t('property.type.status')} value={status} locked={busy || page.locked} t={t}
      options={choices.map(next => ({ id: next, label: statusLabel(next, t),
        icon: <StateDot state={next === 'done' ? 'done' : next === 'failed' ? 'error'
          : next === 'running' ? 'ongoing' : next === 'review' ? 'warning' : 'idle'} /> }))}
      onSelect={(id) => { choices.filter(value => value === id).forEach((next) => { void change(next) }) }} />
    {blocked ? <p role="status" className={css.note}>{t('record.unsaved')}</p> : null}
    <Modal open={decision !== null} onClose={() => { setDecision(null) }} className={css.modal ?? ''}
      title={t(decision === 'done' ? 'run.accept' : 'task.cancelAction')} closeLabel={t('confirm.cancel')}
      footer={<Button variant="primary" disabled={busy || reason.trim() === ''} onClick={() => {
        setBusy(true)
        const saved = decision === 'done' ? actions.accept(reason, page.id) : actions.cancel(reason, page.id)
        void saved.then((ok) => { if (ok) setDecision(null) }).finally(() => { setBusy(false) })
      }}>{t(decision === 'done' ? 'run.accept' : 'task.cancelAction')}</Button>}>
      <Input aria-label={t(decision === 'done' ? 'run.basis' : 'task.cancel')}
        placeholder={t(decision === 'done' ? 'run.basis' : 'task.cancel')} value={reason}
        onChange={(event) => { setReason(event.target.value) }} />
    </Modal>
  </>
}

function TaskFields({
  pageId,
  meta,
  draft,
  pages,
  collaborators,
  t,
  onSave,
}: {
  readonly draft: Pick<Parameters<SpaceActions['saveAgreement']>[0], 'priority' | 'budget' | 'collaboratorIds'> | undefined
  readonly pageId: string
  readonly meta:
    | {
      revision: number
      objective: string
      acceptanceCriteria: string
      priority: number | null
      budget: { currency: string; amount: number } | null
      collaboratorIds: readonly string[]
      outputPageId: string | null
      cancelReason: string | null
      reopenReason: string | null
      failedChecks: readonly { code: string; message: string }[]
    }
    | undefined
  readonly pages: readonly { id: string; title: string }[]
  readonly collaborators: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onSave: (patch: {
    budget?: { currency: string; amount: number } | null
    collaboratorIds?: readonly string[]
    objective?: string
    acceptanceCriteria?: string
    priority?: number | null
    cancelReason?: string | null
    reopenReason?: string | null
    outputPageId?: string | null
    failedChecks?: { code: string; message: string }[]
  }, expectedRevision?: number) => void
}) {
  const priority = draft?.priority === undefined ? meta?.priority : draft.priority
  const budget = draft?.budget === undefined ? meta?.budget : draft.budget
  const [priorityEdit, setPriorityEdit] = useState<string | null>(null)
  const [amountEdit, setAmountEdit] = useState<string | null>(null)
  const currencyAtFocus = useRef<string | null>(null)
  const priorityRevision = useRef<number | undefined>(undefined)
  const budgetRevision = useRef<number | undefined>(undefined)
  const currencies = Intl.supportedValuesOf('currency')
  const currencyNames = new Intl.DisplayNames(appLocale(), { type: 'currency' })
  return (
    <div className={css.managementFields}>
      <ManagementField label={t('task.priority')} icon={<IconChecklistOutlineRegular size={16} />}>
        <div className={css.weightControl}>
          <input className={css.agentInlineInput} aria-label={t('task.priority')} type="number" step={1}
            placeholder={t('db.none')} value={priorityEdit ?? priority ?? ''}
            onFocus={() => { priorityRevision.current = meta?.revision ?? 1; setPriorityEdit(priority?.toString() ?? '') }}
            onChange={(event) => { setPriorityEdit(event.target.value) }} onBlur={(event) => {
              const value = Number(event.target.value)
              if (event.target.value === '') onSave({ priority: null }, priorityRevision.current)
              else if (Number.isInteger(value)) onSave({ priority: value }, priorityRevision.current)
              setPriorityEdit(null)
            }} />
          <Button size="sm" variant="ghost" aria-label={t('task.increasePriority')}
            onClick={() => { onSave({ priority: (priority ?? 0) + 1 }) }}>
            <IconChevronDownOutlineRegular className={css.increaseWeight} size={14} />
          </Button>
          <Button size="sm" variant="ghost" aria-label={t('task.decreasePriority')}
            onClick={() => { onSave({ priority: (priority ?? 0) - 1 }) }}><IconChevronDownOutlineRegular size={14} /></Button>
          <Button size="sm" variant="ghost" aria-label={t('task.clearPriority')} disabled={priority == null}
            onClick={() => { onSave({ priority: null }) }}>{t('db.none')}</Button>
        </div>
      </ManagementField>
      <ManagementField label={t('task.currency')} icon={<IconChecklistOutlineRegular size={16} />}>
        <SpaceValuePicker label={t('task.currency')} value={budget?.currency ?? ''} locked={false} t={t}
          options={[{ id: '', label: t('db.none'), icon: <IconChecklistOutlineRegular /> },
            ...[...new Set([...currencies, ...(budget == null ? [] : [budget.currency])])]
              .map(currency => ({ id: currency,
                label: currencies.includes(currency) ? `${currency} · ${currencyNames.of(currency) ?? currency}` : currency,
                icon: <IconChecklistOutlineRegular /> }))]}
          onSelect={(currency) => { onSave({ budget: currency === '' ? null : { currency, amount: budget?.amount ?? 0 } }) }} />
      </ManagementField>
      <ManagementField label={t('task.amount')} icon={<IconChecklistOutlineRegular size={16} />}>
        <input className={css.agentInlineInput} aria-label={t('task.amount')}
          type="number" min={0} step="any" disabled={budget == null} value={amountEdit ?? budget?.amount ?? ''}
          onFocus={() => {
            budgetRevision.current = meta?.revision ?? 1
            currencyAtFocus.current = budget?.currency ?? null
            setAmountEdit(budget?.amount.toString() ?? '')
          }} onChange={(event) => { setAmountEdit(event.target.value) }} onBlur={(event) => {
            const amount = Number(event.target.value)
            if (event.target.value === '') onSave({ budget: null }, budgetRevision.current)
            else if (currencyAtFocus.current !== null && Number.isFinite(amount) && amount >= 0) {
              onSave({ budget: { currency: currencyAtFocus.current, amount } }, budgetRevision.current)
            }
            setAmountEdit(null)
          }} />
      </ManagementField>
      <ManagementField label={t('task.collaborators')} icon={<IconAgentPresetOutlineRegular size={16} />}>
        <PageSetPicker kind="person" label={t('task.collaborators')} value={draft?.collaboratorIds ?? meta?.collaboratorIds ?? []}
          pages={collaborators} t={t} onChange={(collaboratorIds) => { onSave({ collaboratorIds }) }} />
      </ManagementField>
      <ManagementField label={t('task.output')} icon={<IconDeliverDocRegular size={16} />}>
        <SpaceValuePicker label={t('task.output')} value={meta?.outputPageId ?? ''} locked={false} t={t}
          options={[{ id: '', label: t('db.none'), icon: <IconDeliverDocRegular /> },
            ...pages.filter(page => page.id !== pageId).map(page => ({ id: page.id, label: page.title, icon: <IconDeliverDocRegular /> }))]}
          onSelect={(id) => { onSave({ outputPageId: id === '' ? null : id }) }} />
      </ManagementField>
      {meta?.cancelReason ? <ManagementField label={t('task.cancel')} icon={<IconChecklistOutlineRegular size={16} />}>
        <span>{meta.cancelReason}</span>
      </ManagementField> : null}
      {meta?.reopenReason ? <ManagementField label={t('task.reopen')} icon={<IconChecklistOutlineRegular size={16} />}>
        <span>{meta.reopenReason}</span>
      </ManagementField> : null}
      {(meta?.failedChecks.length ?? 0) > 0 ? <ManagementField label={t('task.checks')} icon={<IconChecklistOutlineRegular size={16} />}>
        <ul>{meta?.failedChecks.map(check => <li key={`${check.code}:${check.message}`}>{check.message}</li>)}</ul>
      </ManagementField> : null}
    </div>
  )
}

function TriggerForm({
  agents,
  properties,
  t,
  onAdd,
}: {
  readonly agents: readonly { id: string; name: string }[]
  readonly properties: readonly { id: string; name: string }[]
  readonly t: SpaceTranslate
  readonly onAdd: (propertyId: string, agentId: string) => void
}) {
  const [propertyId, setPropertyId] = useState(properties[0]?.id ?? '')
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '')
  return (
    <section className={css.managementSection}>
      <div className={css.managementFields}>
        <ManagementField label={t('db.columns')} icon={<IconDatabaseOutlineRegular size={16} />}>
          <SpaceValuePicker label={t('db.trigger')} value={propertyId} locked={false} t={t}
            options={properties.map(property => ({ id: property.id, label: property.name, icon: <IconDatabaseOutlineRegular /> }))}
            onSelect={setPropertyId} />
        </ManagementField>
        <ManagementField label={t('agent.new')} icon={<IconAgentPresetOutlineRegular size={16} />}>
          <SpaceValuePicker label={t('agent.new')} value={agentId} locked={false} t={t}
            options={agents.map(agent => ({ id: agent.id, label: agent.name, icon: <IconNewChatOutlineRegular /> }))}
            onSelect={setAgentId} />
        </ManagementField>
      </div>
      <div className={css.managementActions}>
        <Button
          size="sm" variant="ghost" disabled={propertyId === '' || agentId === ''}
          onClick={() => {
            onAdd(propertyId, agentId)
          }}
        >
          {t('db.trigger')}
        </Button>
      </div>
    </section>
  )
}

function HomeTasks({ screen, actions, t, onOpen, onOpenSession, requestNativeReview, useResource }: NativeReviewProps & {
  screen: SpaceScreen
  actions: SpaceActions
  t: SpaceTranslate
  onOpen: (id: string) => void
  onOpenSession: (id: string) => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [parentId, setParentId] = useState<string | null>(null)
  const snapshot = screen.snapshot
  if (snapshot === null) return null
  const tasks = snapshot.pages.filter(page => page.lifecycle === 'active' && (page.kind === 'task' || page.assigneeAgentId !== null))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  const selected = tasks.find(page => page.id === selectedId) ?? tasks[0]
  const members = snapshot.members.filter(member => member.status === 'active').map(member => ({
    id: member.principalId,
    name: snapshot.principals.find(principal => principal.id === member.principalId)?.displayName ?? member.principalId,
  }))
  return <section className={css.homeSection} aria-label={t('home.assigned')}>
    <h2><IconChecklistOutlineRegular size={16} />{t('home.assigned')}</h2>
    <div className={css.taskActions}><span>{t('task.location')}</span>
      <SpaceTaskLocation snapshot={snapshot} value={parentId} onChange={setParentId} t={t} />
    </div>
    <SpaceDatabaseView key={`home-tasks:${snapshot.space.id}`} databaseId={snapshot.space.id}
      queryRows={tasks} rowLimit={expanded ? undefined : 5} schemaRevision={0}
      rowPaths={Object.fromEntries(tasks.map(task => [task.id, spacePagePath(snapshot.pages, task.id)]))}
      pages={snapshot.pages} members={members} properties={[]} values={snapshot.propertyValues}
      dependencies={snapshot.dependencies} views={[]} selectedViewId={null} onSelectView={actions.selectDatabaseView}
      titleDrafts={screen.titleDrafts} cellDrafts={screen.cellDrafts} onTitleDraft={actions.updateTitleDraft}
      onDiscardTitleDraft={actions.discardTitleDraft} onRename={actions.renamePage} onCell={actions.setCell}
      onDiscardCell={actions.discardCellDraft} onCellDraft={actions.updateCellDraft} onOpen={setSelectedId} t={t}
      onButton={(id, propertyId) => { void actions.executePropertyButton(id, propertyId) }}
      onAddRow={() => { void actions.addCollectionRow(parentId, t('database.untitled'), undefined, 'task') }}
      assignment={{ ...recordAssignees(snapshot),
        avatars: screen.avatars, onAssign: actions.assign, onExecute: actions.prepareRecordRun }} />
    {tasks.length <= 5 ? null : <Button size="sm" variant="ghost" onClick={() => { setExpanded(value => !value) }}>
      {expanded ? t('task.showLess') : t('task.showMore', { count: tasks.length - 5 })}
    </Button>}
    {selected === undefined ? null : <HomeTaskDetails key={selected.id} page={selected} screen={screen} snapshot={snapshot}
      actions={actions} t={t} onOpen={onOpen} onOpenSession={onOpenSession}
      requestNativeReview={requestNativeReview} useResource={useResource} />}
  </section>
}

function SpaceTaskBrief({ taskId, screen, actions, t }: {
  taskId: string
  screen: SpaceScreen
  actions: SpaceActions
  t: SpaceTranslate
}) {
  const draft = screen.agreementDrafts[taskId]
  const meta = screen.snapshot?.taskMeta.find(item => item.pageId === taskId)
  return <div className={css.taskBrief}>
    <AgreementField label={t('task.objective')} icon={<IconDeliverDocRegular size={16} />} revision={meta?.revision ?? 1}
      value={draft?.request.objective ?? meta?.objective ?? ''}
      onCommit={(objective, revision, original) => {
        void actions.saveAgreement({ objective }, revision, taskId, { objective: original })
      }} />
    <AgreementField label={t('task.criteria')} icon={<IconCheckOutlineRegular size={16} />} revision={meta?.revision ?? 1}
      value={draft?.request.acceptanceCriteria ?? meta?.acceptanceCriteria ?? ''}
      onCommit={(acceptanceCriteria, revision, original) => {
        void actions.saveAgreement({ acceptanceCriteria }, revision, taskId, { acceptanceCriteria: original })
      }} />
    {draft?.status !== 'error' ? null : <div className={css.taskActions}>
      <span role="alert">{t('editor.saveFailed')}{' · '}{draft.issue === 'conflict' ? t('task.agreementConflict')
        : draft.issue === 'transport' ? t('task.agreementTransport') : draft.error ?? t('task.agreementRetry')}</span>
      <Button size="sm" variant="ghost" onClick={() => { void actions.retryAgreement(taskId) }}>
        <IconRefreshOutlineRegular size={16} />{t('editor.retry')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { actions.discardAgreement(taskId) }}>{t('editor.restoreServer')}</Button>
    </div>}
  </div>
}

/**
 * Edit the optional agreement settings and weighted plan from a task management surface.
 * @param props - selected task, authorized Space snapshot and mutation actions.
 * @returns the collapsible task settings.
 */
export function SpaceTaskAdvanced({ taskId, screen, actions, t, showBrief = false }: {
  taskId: string
  screen: SpaceScreen
  actions: SpaceActions
  t: SpaceTranslate
  showBrief?: boolean
}) {
  const snapshot = screen.snapshot
  const draft = screen.agreementDrafts[taskId]
  const meta = snapshot?.taskMeta.find(item => item.pageId === taskId)
  const items = (snapshot?.planItems ?? []).filter(item => item.taskPageId === taskId)
  return <details className={css.settingsSection}>
    <summary>{t('task.details')}</summary>
    {!showBrief ? null : <SpaceTaskBrief taskId={taskId} screen={screen} actions={actions} t={t} />}
    <TaskFields pageId={taskId} draft={draft?.request} meta={meta} pages={snapshot?.pages ?? []}
      collaborators={(snapshot?.principals ?? []).filter(principal => principal.kind === 'agent'
        ? snapshot?.agents.some(agent => agent.id === principal.id && agent.status === 'active')
        : principal.kind !== 'automation' && (principal.id === 'owner'
        || snapshot?.members.some(member => member.principalId === principal.id && member.status === 'active')))
        .map(principal => ({ id: principal.id, title: principal.displayName }))}
      t={t} onSave={(patch, revision) => { void actions.saveAgreement(patch, revision, taskId) }} />
    <PlanEditor items={items} t={t}
      onAdd={(title, weight, parentId) => { void actions.addPlanItem(title, weight, parentId, taskId) }}
      onAccept={(id) => { void actions.acceptPlan(id) }} onDrop={(id) => { void actions.dropPlan(id) }}
      onCancel={(reason) => { void actions.cancel(reason, taskId) }} onReopen={(reason) => { void actions.reopen(reason, taskId) }} />
  </details>
}

function HomeTaskDetails({
  page, screen, snapshot, actions, t, onOpen, onOpenSession, requestNativeReview, useResource,
}: NativeReviewProps & {
  page: PageRecord & { id: string }
  screen: SpaceScreen
  snapshot: NonNullable<SpaceScreen['snapshot']>
  actions: SpaceActions
  t: SpaceTranslate
  onOpen: (id: string) => void
  onOpenSession: (id: string) => void
}) {
  const [basis, setBasis] = useState('')
  const [blocked, setBlocked] = useState(false)
  const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
  const runs = snapshot.runs.filter(run => run.taskPageId === page.id).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
  const active = runs.find(run => run.endedAt === null)
  const listedAssignee = directoryAssignee(snapshot, page.assigneeAgentId)
  const runRefusal = listedAssignee === undefined ? undefined : directoryRunRefusal(listedAssignee)
  const items = snapshot.planItems.filter(item => item.taskPageId === page.id)
  const currentItems = items.filter(item => item.planRevision === meta?.planRevision && item.countable && item.state !== 'dropped')
  const total = currentItems.reduce((sum, item) => sum + item.weight, 0)
  const accepted = currentItems.reduce((sum, item) => sum + (item.state === 'accepted' ? item.weight : 0), 0)
  return <section className={css.homeTaskDetails} aria-label={t('home.taskInstructions')}>
    <header><h3>{page.title}</h3><Button size="sm" variant="ghost" onClick={() => { onOpen(page.id) }}>
      <IconDeliverDocRegular size={16} />{t('home.openRecord')}</Button>
    <Button size="sm" variant="ghost" disabled={active !== undefined || runRefusal !== undefined} onClick={() => {
      void actions.prepareRecordRun(page.id).then((handled) => { setBlocked(!handled) })
    }}>
      <IconPlayOutlineRegular size={16} />{t('run.start')}</Button></header>
    <p className={css.note} aria-label={t('task.path')}>{spacePagePath(snapshot.pages, page.id)}</p>
    {blocked ? <p role="status" className={css.note}>{t('record.unsaved')}</p> : null}
    {runRefusal === undefined ? null : <p role="status" className={css.note}>{t(runRefusal)}</p>}
    {page.kind !== 'task' ? <p className={css.note}>{t('execution.placeholder')}</p> : <>
      <div className={css.managementFields}>
        <ManagementField label={t('database.status')} icon={<IconChecklistOutlineRegular size={16} />}>
          <TaskStatusField page={page} hasRun={active !== undefined} actions={actions} t={t} />
        </ManagementField>
        <ManagementField label={t('due')} icon={<IconClockOutlineRegular size={16} />}>
          <Input type="date" aria-label={t('due')} value={page.dueAt?.slice(0, 10) ?? ''}
            onChange={(event) => { void actions.setDue(event.target.value === '' ? null : `${event.target.value}T00:00:00.000Z`, page.id) }} />
        </ManagementField>
      </div>
      <SpaceTaskBrief taskId={page.id} screen={screen} actions={actions} t={t} />
      {total === 0 ? null : <div className={css.homeTaskProgress}>
        <ProgressTrack
          className={css.homeTaskTrack}
          value={accepted / total}
          label={t('plan.progress', { ratio: Math.round((accepted / total) * 100) })}
          valueText={t('plan.count', { done: accepted, total })}
        />
        <span>{t('plan.count', { done: accepted, total })}</span>
      </div>}
      {runs.length === 0 ? null : <SpaceAiReview taskId={page.id} screen={screen} t={t} actions={actions}
        openSession={onOpenSession} requestNativeReview={requestNativeReview} useResource={useResource} />}
      {active?.phase !== 'submitted' ? null : <details className={css.manualAcceptance}>
        <summary><IconChevronDownOutlineRegular size={14} />{t('native.manualAcceptance')}</summary><div className={css.homeTaskAcceptance}>
          <Input aria-label={t('run.basis')} placeholder={t('run.basis')} value={basis}
            onChange={(event) => { setBasis(event.target.value) }} />
          <Button variant="secondary" size="sm" disabled={basis.trim() === ''} onClick={() => { void actions.accept(basis, page.id) }}>
            <IconCheckOutlineRegular size={16} />{t('run.accept')}</Button>
        </div></details>}
      <SpaceTaskAdvanced taskId={page.id} screen={screen} actions={actions} t={t} />
    </>}
    {runs.length === 0 ? null : <section className={css.homeTaskRuns} aria-label={t('run.history')}>
      <h4>{t('run.history')}</h4>
      {runs.map((run) => {
        const outcome = spaceRunLabel(run, snapshot.acceptances, t)
        const { sessionId } = run
        return <div key={run.id}>
          <span>{outcome}</span>
          <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString(appLocale())}</time>
          {sessionId === null ? null : <Button size="sm" variant="ghost" onClick={() => {
            onOpenSession(sessionId)
          }}><IconNewChatOutlineRegular size={16} />{t('session.open')}</Button>}
        </div>
      })}
    </section>}
  </section>
}
