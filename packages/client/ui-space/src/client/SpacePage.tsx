import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/dsh-space/references'
import { SpaceBacklinks } from './SpaceBacklinks.tsx'
import { CopyContentReference, SpaceContentReference } from './SpaceContentReference.tsx'
import { SpaceTaskLocation } from './SpaceTaskLocation.tsx'
import { SpacePageActivity } from './SpaceTeamActivity.tsx'
import { contentReferenceAccessKey } from './reference-access.ts'
import type { ResolveLinkedContent } from './SpaceLinkedContent.tsx'
import { spacePagePath } from './page-location.ts'
import { spaceRunLabel } from './run-outcome.ts'
import { projectLink, projectScope } from './project.ts'
import { SpaceAiReview } from './SpaceNativeWork.tsx'
/** The workspace page: a page tree and the open page, board, or table. */

import { useCallback, useEffect, useMemo, useRef, useState, type CompositionEvent, type FocusEvent, type ReactNode } from 'react'
import {
  Button,
  FileTypeIcon,
  IconFolderOpenOutlineRegular,
  Input,
  Switch,
  StateDot,
  IconBrowseOutlineRegular,
  MarkdownText,
  Menu,
  Modal,
  Sheet,
  Tooltip,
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
  IconChevronRightOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconRefreshOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCheckOutlineRegular,
  IconPlusOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime, PropsRenderFactories, PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { AgentRecord, PageRecord, TaskStatus } from '@moonweaveai/dsh-api-space-controller/types'
import { TASK_STATUSES, teamMembers, transitionTask } from '@moonweaveai/dsh-space/types'
import type { SpaceKey } from './locales.ts'
import type { SpaceActions, SpaceDocumentDraft, SpaceScreen } from './store.ts'
import { diffLines } from 'diff'
import Papa from 'papaparse'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-documentpreview/client'
import type { SpaceInjected } from './index.ts'
import { SpaceCreationWizard } from './SpaceCreationWizard.tsx'
import css from './SpacePage.module.css'
import { SpaceDocumentEditor } from './SpaceDocumentEditor.tsx'
import { documentMarkdown } from './document-markdown.ts'
import { SpaceComments, type SpaceCommentContext } from './SpaceComments.tsx'
import type { SpaceCommentSelection } from './SpaceCommentAnchors.tsx'
import { SpaceSourceEditor, type SpaceSourceEditorProps } from './SpaceSourceEditor.tsx'
import { SpaceProjectWorkbench } from './SpaceProjectWorkbench.tsx'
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
import { SpaceDirectory, SpaceLanding, SpaceLandingHeading, type SpaceLandingCreate } from './SpaceLanding.tsx'
import landingCss from './SpaceLanding.module.css'
import { SpacePublicLink } from './SpacePublicLink.tsx'
import managementCss from './SpaceManagementFlows.module.css'
import { SpaceMembers } from './SpaceMembers.tsx'
import { SpaceSettings } from './SpaceSettings.tsx'
import { SpaceTrash } from './SpaceTrash.tsx'
import { SpaceDatabaseView } from './SpaceDatabaseView.tsx'
import './SpaceViewSlot.ts'
import { databaseRows, rowValues } from './view-rows.ts'
import type { ViewRendererKindsInjected } from './view-renderer-kinds.ts'

/** Translate one space-page key. */
export type SpaceTranslate = (key: SpaceKey, values?: Record<string, string | number>) => string

/** Props the page reads. The slot host also passes framework fields. */
export type SpacePageProps = Omit<SpaceInjected, 'navigate' | 'humanTask'>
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
  publicLinks,
  openPage: activatePage,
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
      if (modelCatalogMounted.current) setModelError(error instanceof Error ? error.message : String(error))
    }).finally(() => {
      modelRequest.current = undefined
      if (modelCatalogMounted.current) setModelLoading(false)
    })
    modelRequest.current = request
    return request
  }, [loadModels])
  const [destination, setDestination] = useState<SpaceDestination | 'page' | 'reference'>('page')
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
  const [databaseRow, setDatabaseRow] = useState<{ parentId: string; id: string; access: number | undefined }>()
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
      else { setDestination(target); setPanel(null); setSearchOpen(false) }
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
  const page = snapshot?.pages.find(item => item.id === screen.pageId)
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
  const beginComment = async (anchor: string, unit: SpaceCommentContext['unit'], selection?: SpaceCommentSelection): Promise<void> => {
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
  const databaseDescription = isDatabase ? revision?.text?.split(/\r?\n/).find(line => line.trim() !== '')?.trim() : undefined
  const audience = snapshot?.pageMeta?.find(item => item.pageId === page?.id)?.audience ?? 'space'
  const pageId = page?.id
  const publicLinkActions = useMemo(() => pageId === undefined || publicLinks === undefined
    ? undefined : publicLinks(pageId), [pageId, publicLinks])
  const canRequestPublicLink = publicLinkActions !== undefined && page?.kind === 'content'
    && page.bodyKind === 'prose' && page.lifecycle === 'active'
  const members = snapshot?.members.filter(item => item.status === 'active').map(item => ({
    id: item.principalId,
    name: snapshot.principals.find(principal => principal.id === item.principalId)?.displayName ?? item.principalId,
  })) ?? []
  const activePages = snapshot?.pages.filter(item => item.lifecycle === 'active') ?? []
  const propertyValues = snapshot?.propertyValues ?? []
  const databaseProperties = snapshot?.databases.find(item => item.pageId === page?.id)?.properties ?? []
  const referenceRevision = page === undefined ? null : store.referenceRevision(page.id)
  const pageSourceReference = screen.spaceId !== null && page !== undefined && referenceRevision !== null
    ? { type: 'page' as const, spaceId: screen.spaceId, pageId: page.id, revisionId: referenceRevision } : undefined
  const viewerRole = screen.actorId === null ? 'owner' : snapshot?.members
    .find(member => member.principalId === screen.actorId && member.status === 'active')?.role
  const canManageSpace = viewerRole === 'owner' || viewerRole === 'admin'
  const workspaceNoticeId = useRef(0)
  const [workspaceNotice, setWorkspaceNotice] = useState<{ id: number; message: string; undo?: () => Promise<boolean> }>()
  const readingPage = destination === 'page'
  const selectedDatabaseRow = readingPage && isDatabase && databaseRow?.parentId === page?.id
    && databaseRow?.access === screen.referenceAccessVersion
    ? activePages.find(item => item.id === databaseRow?.id && item.parentId === page?.id)
    : undefined
  const management =
    destination === 'agent' ||
    destination === 'external' ||
    destination === 'help'
  const openPage = (id: string): void => {
    setDatabaseRow(undefined)
    setAgentTab('chat')
    setSearchOpen(false)
    setDestination('page')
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
  const navigate = (next: SpaceDestination): void => {
    setDatabaseRow(undefined)
    store.cancelReferenceNavigation()
    if (next === 'search') { setSearchOpen(true); return }
    setDestination(next)
    if (next === 'home' || next === 'tasks') void store.refresh()
    setPanel(null)
  }
  const inspectDatabaseRow = (id: string): void => {
    if (page !== undefined && activePages.some(item => item.id === id && item.parentId === page.id)) {
      setDatabaseRow({ parentId: page.id, id, access: screen.referenceAccessVersion })
    }
  }
  const createLandingItem = async (kind: SpaceLandingCreate): Promise<void> => {
    const template = kind === 'meeting'
      ? ['space.meetingAgenda', 'space.meetingNotes', 'space.meetingTodos'] as const
      : kind === 'plan' ? ['space.planGoals', 'space.planSteps'] as const : []
    const text = template.map(heading => `## ${t(heading)}`).join('\n\n')
    if (await store.createPage('content', t(kind === 'meeting' ? 'space.meetingPage' : kind === 'plan' ? 'space.planPage' : 'page.new'),
      null, undefined, text)) setDestination('page')
  }
  const destinationTitle =
    destination === 'reference' ? screen.contentReference?.title ?? t('reference.section') : destination === 'agent'
      ? t('agent.new')
      : destination === 'all' ? t('space.all') : destination === 'page'
        ? (page?.title ?? t('entry.home'))
        : destination === 'home'
          ? t('entry.home')
          : destination === 'search'
            ? t('search')
            : destination === 'inbox'
              ? t('shell.inbox')
              : destination === 'tasks'
                ? t('task.overview')
                : destination === 'members'
                  ? t('page.members')
                  : destination === 'mounts'
                    ? t('mounts.heading')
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
  const standardRecord = readingPage && page !== undefined && agent === undefined && page.kind !== 'task'
  const showReturn = standardRecord || settingsOpen || destination === 'all' || destination === 'pages'
    || destination === 'databases' || destination === 'trash' || destination === 'members' || destination === 'members-invite'
  const landingOpen = destination === 'home' || readingPage && page === undefined || destination === 'all'
    || destination === 'create' || destination === 'pages' || destination === 'databases'
    || destination === 'trash' || destination === 'members' || destination === 'members-invite' || settingsOpen
  if (!creatingInitialSpace && screen.status === 'loading' && screen.spaces.length === 0) return <div className={css.loading} aria-busy="true" />
  if (!creatingInitialSpace && screen.spaces.length === 0 && screen.error !== null) return <section className={css.welcome}>
    <div><p role="alert">{screen.error}</p><Button onClick={() => { void store.refresh() }}>
      <IconRefreshOutlineRegular size={16} />{t('editor.retry')}
    </Button></div>
  </section>
  if (screen.spaces.length === 0 || creatingInitialSpace) {
    return <section className={css.welcome}>
      <SpaceCreationWizard t={t} createSpace={(name) => {
        setCreatingInitialSpace(true)
        return store.createSpaceRecord(name)
      }} saveIdentity={store.saveSpaceIdentity} onFinish={(destination) => { setCreatingInitialSpace(false); navigate(destination) }} />
    </section>
  }
  return (
    <div className={css.shell}>
      <main className={css.main}>
        {showReturn && <nav className={landingCss.returnBar} aria-label={t('space.returnNavigation')} data-window-drag>
          <Button size="sm" variant="ghost" icon={<IconChevronLeftOutlineRegular size={14} />}
            onClick={() => { navigate('home') }}>
            {t('space.returnHome')}
          </Button>
          <span>{t('space.label')}</span>
        </nav>}
        {!landingOpen && <header className={css.toolbar} data-record={standardRecord ? isDatabase ? 'database' : 'page' : undefined}>
          <nav className={css.breadcrumb} aria-label={t('tree.label')}>
            <button
              type="button"
              onClick={() => {
                navigate(standardRecord ? isDatabase ? 'databases' : 'pages' : 'home')
              }}
            >
              {standardRecord ? t(isDatabase ? 'space.homeDatabases' : 'space.homePages') : snapshot?.space.title}
            </button>
            <IconChevronRightOutlineRegular size={12} />
            {readingPage && page?.parentId != null ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (page.parentId !== null) openPage(page.parentId)
                  }}
                >
                  {snapshot?.pages.find(item => item.id === page.parentId)?.title}
                </button>
                <IconChevronRightOutlineRegular size={12} />
              </>
            ) : null}
            <span>{destinationTitle}</span>
          </nav>
          {page !== undefined && (readingPage || management) ? (
            <div className={css.toolbarActions}>
              {standardRecord && !isDatabase && <time className={landingCss.editDate} dateTime={page.updatedAt}>
                <IconClockOutlineRegular size={12} />{t('space.lastEdited', { date: new Date(page.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) })}
              </time>}
              {screen.spaceId === null ? null : <CopyContentReference t={t} label={page.title} url={contentReferenceLink({ type: 'page', spaceId: screen.spaceId, pageId: page.id })} />}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void beginComment('page', 'page')
                }}
              >
                <IconNewChatOutlineRegular size={15} />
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
                <IconShareOutlineRegular size={15} />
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
                  <Tooltip label={t('page.menu')}>
                    <button
                      type="button"
                      className={css.iconButton}
                      aria-label={t('page.menu')}
                      onClick={() => {
                        setMenuOpen(value => !value)
                      }}
                    >
                      <IconEllipsisOutlineRegular size={18} />
                    </button>
                  </Tooltip>
                }
                items={[
                  { id: 'favorite', label: page.favorite ? t('unfavorite') : t('favorite') },
                  { id: 'appearance', label: t('page.appearance') },
                  ...(standardRecord ? [{ id: 'cover', label: t('page.cover') }] : []),
                  { id: 'permissions', label: t('page.permissions') },
                  { id: 'history', label: t('revisions') },
                  { id: 'activity', label: t('agent.activity') },
                  { id: 'actions', label: t('page.actions') },
                  ...(snapshot?.creatableParentPageIds.includes(page.id) === true ? [{ id: 'task', label: t('task.child') }] : []),
                  { id: 'duplicate', label: t('duplicate') },
                  { id: 'trash', label: t('trash'), danger: true },
                ]}
                onSelect={(id) => {
                  setMenuOpen(false)
                  if (id === 'favorite') void store.favorite(!page.favorite)
                  else if (id === 'task') void store.createPage('task', t('task.new'), page.id)
                  else if (id === 'duplicate') void store.duplicate()
                  else if (id === 'trash') void store.trash()
                  else if (id === 'cover') { setAppearancePart('cover'); setPanel('appearance') }
                  else if (
                    id === 'appearance' ||
                    id === 'permissions' ||
                    id === 'history' ||
                    id === 'activity' ||
                    id === 'actions'
                  ) {
                    if (id === 'appearance') setAppearancePart('page')
                    setPanel(id)
                  }
                }}
              />
            </div>
          ) : null}
        </header>}
        {screen.error === null ? null : (
          <p role="alert" className={css.errorBanner}>
            {screen.error}
          </p>
        )}
        <div className={css.viewport} data-comments={panel === 'comments' && readingPage} data-project={destination === 'mounts'}>
          {destination === 'reference' && screen.contentReference != null ? <SpaceContentReference key={screen.contentReference.url} resolved={screen.contentReference} t={t} onOpen={openContentReference} /> : null}
          {destination === 'mounts' ? <SpaceProjectWorkbench onOpenReference={openContentReference} loadContentReferences={loadContentReferences} screen={screen} actions={store} t={t} renderFactorySlot={renderFactorySlot} /> : null}
          {destination === 'home' || readingPage && page === undefined
            ? <SpaceLanding snapshot={snapshot} t={t} onOpen={openPage} onNavigate={navigate} onCreate={createLandingItem} /> : null}
          {destination === 'tasks' && <section className={css.homeSheet}>
            <HomeTasks key={screen.spaceId} screen={screen} actions={store} t={t} onOpen={openPage} onOpenSession={openSession}
              requestNativeReview={requestNativeReview} useResource={useResource} />
          </section>}
          {(destination === 'pages' || destination === 'databases') &&
            <SpaceDirectory key={destination} kind={destination} snapshot={snapshot} t={t} onOpen={openPage}
              onNavigate={navigate} onCreate={createLandingItem} onCreateDatabase={async (...args) => {
                const created = await store.createDatabaseDraft(...args)
                if (created) setDestination('page')
                return created
              }} />}
          {destination === 'create' && <SpaceCreationWizard t={t} createSpace={store.createSpaceRecord} saveIdentity={store.saveSpaceIdentity} onCancel={() => { navigate('home') }}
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
              <SectionList
                label={t('shell.templates')}
                items={activePages.filter(
                  item => item.tags.includes('template') || item.organizationRole === 'collection',
                )}
                onOpen={openPage}
              />
            </section>
          ) : null}
          {destination === 'all' && <SpaceList spaces={screen.spaces} currentId={screen.spaceId} actions={store} t={t}
            canRestore={canManageSpace} onCreate={() => { navigate('create') }} onOpen={(id) => { void store.selectSpace(id).then(() => { setDestination('home') }) }}
            onSettings={(id) => { void store.selectSpace(id).then(() => { navigate('settings') }) }} />}
          {settingsOpen && <section className={landingCss.content}>
            <SpaceLandingHeading title={t('settings.heading')} subtitle={snapshot?.space.title} breadcrumb={<nav className={landingCss.crumb} aria-label={t('tree.label')}>
              <button type="button" onClick={() => { navigate('home') }}>{snapshot?.space.title}</button>
              <IconChevronRightOutlineRegular size={12} /><span>{t('settings.heading')}</span>
            </nav>} />
            <SpaceSettings key={`${screen.spaceId}:${destination}`} initialTab={destination === 'settings-folders' ? 'folders' : 'general'}
              folderCount={snapshot?.mounts.filter(mount => mount.status === 'active').length ?? 0} space={snapshot?.space} actions={store} t={t} canManage={canManageSpace}
              onExit={(undo, message) => {
                setWorkspaceNotice({ id: ++workspaceNoticeId.current, message, undo })
                setDestination('all')
              }} folders={<MountForm load={loadDirectories} pick={pickDirectory} store={store} t={t} canManage={canManageSpace}
                mounts={(snapshot?.mounts ?? []).filter(mount => mount.status === 'active')} />} />
          </section>}
          {(destination === 'members' || destination === 'members-invite') && <SpaceMembers key={`${screen.spaceId}:${destination}`}
            onBack={() => { navigate('home') }} initialInvite={destination === 'members-invite'} store={store} t={t} name={screen.memberName} error={screen.error}
            spaceId={screen.spaceId} startSso={startSso} useResource={useResource} saveDescription={saveMemberDescription}
            spaceTitle={screen.spaces.find(space => space.id === screen.spaceId)?.title ?? t('space.label')}
            viewerRole={viewerRole} viewerId={screen.actorId} credentialIds={(snapshot?.credentials ?? []).map(item => item.principalId)}
            members={(snapshot?.members ?? []).map((member) => {
              const credential = snapshot?.credentials.find(item => item.principalId === member.principalId)
              const principal = snapshot?.principals.find(person => person.id === member.principalId)
              return { ...member,
                name: principal?.displayName ?? member.principalId,
                human: principal?.kind === 'account' || principal?.kind === 'local-user',
                ...(credential?.email === undefined ? {} : { email: credential.email }),
                ...(credential?.pendingInvitation === undefined ? {} : { pendingInvitation: credential.pendingInvitation }),
              }
            })} />}
          {destination === 'trash' && <SpaceTrash pages={snapshot?.pages ?? []} actions={store} t={t}
            canPurge={viewerRole === 'owner'} onBack={() => { navigate('pages') }} />}
          {page !== undefined && (readingPage || management) ? (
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
                            <IconChecklistOutlineRegular size={24} />
                          ) : isDatabase ? (
                            <IconDatabaseOutlineRegular size={24} />
                          ) : page.kind === 'organization' ? (
                            <IconFolderOpenOutlineRegular size={24} />
                          ) : (
                            <IconDeliverDocRegular size={24} />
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
                      && snapshot?.creatableParentPageIds.includes(page.id) === true)) ? <Button size="sm" variant="ghost" onClick={() => {
                        setAppearancePart('cover')
                        setPanel('appearance')
                      }}><IconBrowseOutlineRegular size={15} />{t('page.cover')}</Button> : null}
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
                  <Button size="sm" variant="accent" icon={<IconPlusOutlineRegular size={16} />}
                    onClick={() => { void store.addRow(t('database.untitled')) }}>{t('database.row')}</Button>
                </div>}
              </div>
              {databaseDescription !== undefined && <p className={css.databaseDescription}>{databaseDescription}</p>}
              {snapshot === null || agent !== undefined || isDatabase ? null : <SpacePageAttributes key={`properties:${page.id}`} page={page} snapshot={snapshot}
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
                        {tab === 'chat' ? <IconNewChatOutlineRegular size={15} /> : tab === 'activity'
                          ? <IconClockOutlineRegular size={15} /> : <IconSettingsOutlineRegular size={15} />}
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
                        rootPageIds={snapshot?.creatableParentPageIds ?? []}
                        workSet={
                          snapshot?.workSets
                            .filter(item => item.aiMemberId === agent.id && item.runId === null && item.sessionId === null
                              && item.authorizedBy === (screen.actorId ?? 'owner'))
                            .sort((a, b) => b.revision - a.revision)[0]
                        }
                        agent={agent}
                        t={t}
                        nameField={<AgentNameField agent={agent} actorId={screen.actorId ?? 'owner'} drafts={screen.memberDrafts}
                          editable={viewerRole !== undefined && viewerRole !== 'guest'
                            && snapshot?.creatableParentPageIds.includes(agent.pageId) === true}
                          actions={store} t={t} />}
                        onSave={input => store.saveAgent({ agentId: agent.id, ...input })}

                        onWork={(patch) => {
                          void store.saveWorkSet(patch)
                        }}
                        onSpawn={(name) => {
                          void store.spawnAgent(agent.id, name)
                        }}
                        agents={snapshot?.agents ?? []}
                        onSend={(targetId, text) => {
                          void store.sendAgent(agent.id, targetId, text)
                        }}
                      />
                      {snapshot === null ? null : <details className={css.settingsSection}>
                        <summary>{t('page.properties')}</summary>
                        <SpacePageAttributes page={page} snapshot={snapshot} actions={store}
                          cellDrafts={screen.cellDrafts} avatars={screen.avatars}
                          t={t} onOpen={openPage} />
                      </details>}
                    </>
                  ) : null}
                  {agentTab !== 'settings' && snapshot !== null ? <SpaceAgentWorkspace key={`${agent.id}:${agentTab}`}
                    agent={agent} snapshot={snapshot} actions={store} avatars={screen.avatars} t={t} activity={agentTab === 'activity'}
                    onOpenPage={openPage} onOpenSession={openSession}
                    bindings={screen.bindings.filter(binding => binding.agentId === agent.id)}
                    renderSlot={renderSlot} /> : null}
                </>
              )}

              {isDatabase ? (
                <SpaceDatabaseView
                  key={`database:${page.id}`}
                  pages={snapshot?.pages ?? []}
                  databaseId={page.id}
                  detailControls
                  {...(snapshot?.creatableParentPageIds.includes(page.id) === true ? { onDeleteView: store.deleteDatabaseView } : {})}
                  members={members}
                  cellDrafts={screen.cellDrafts}
                  onDiscardCell={store.discardCellDraft}
                  assignment={{ agents: snapshot?.agents.filter(agent => agent.status === 'active' && agent.mayOwnTasks) ?? [],
                    avatars: screen.avatars, onAssign: store.assign, onExecute: store.prepareRecordRun }}
                  onTrashRow={store.trash}
                  canTrashRow={id => canManageSpace && snapshot?.creatableParentPageIds?.includes(id) === true}
                  onRename={(id, title, expected) => store.renamePage(id, title, expected)}
                  titleDrafts={screen.titleDrafts}
                  onTitleDraft={store.updateTitleDraft}
                  onDiscardTitleDraft={store.discardTitleDraft}
                  values={propertyValues}
                  properties={databaseProperties}
                  dependencies={snapshot?.dependencies ?? []}
                  views={snapshot?.views ?? []}
                  viewRendererKinds={viewRendererKinds}
                  renderView={(view) => {
                    const viewRows = databaseRows(activePages, page.id)
                    return renderSlot('space.database.view', {
                      view,
                      properties: databaseProperties,
                      rows: viewRows,
                      values: rowValues(propertyValues, viewRows),
                      onOpen: (id) => { if (viewRows.some(row => row.id === id)) inspectDatabaseRow(id); else openPage(id) },
                      activity: view.kind === 'activity' ? {
                        spaceId: page.spaceId,
                        actorId: screen.actorId ?? 'owner',
                        members: snapshot === null ? [] : teamMembers(snapshot),
                        actorKinds: Object.fromEntries((snapshot?.principals ?? []).flatMap(principal => principal.kind === 'automation'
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
                    }, { fallback: <p className={css.viewNotice} role="status">{t('view.unavailable')}</p> })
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
                  schemaRevision={snapshot?.databases.find(item => item.pageId === page.id)?.revision ?? 0}
                  onSaveProperty={input => store.savePageProperty({ ...input, pageId: page.id, scope: 'database' })}
                  onRemoveProperty={(propertyId, expectedRevision) => store.removePageProperty({ pageId: page.id, scope: 'database', propertyId, expectedRevision })}
                  onAddRow={() => {
                    void store.addRow(t('database.untitled'))
                  }}
                  buttonAgents={snapshot?.agents ?? []}
                  triggers={snapshot?.triggers ?? []}
                  onConfigureButton={store.configurePropertyButton}
                  onButton={(pageId, propertyId) => {
                    void store.executePropertyButton(pageId, propertyId)
                  }}
                  onCell={(pageId, propertyId, text, expectedText) => store.setCell(pageId, propertyId, text, expectedText)}
                  onOpen={openPage}
                  onInspectRow={inspectDatabaseRow}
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
                  {screen.body?.kind === 'text' ? (
                    screen.body.mediaType === 'text/markdown' && (page.bodyKind === 'file' || page.bodyKind === 'mount-file') ? (
                      <MarkdownFile reference={pageSourceReference} loadContentReferences={loadContentReferences} onOpenReference={openContentReference} key={`markdown-file:${page.id}`} pageId={page.id} revisionId={page.headRevisionId} title={page.title}
                        onRewrite={(selection) => { store.requestRevision(page.id, { ...selection, unit: 'char' }) }}
                        text={screen.body.text} draft={screen.documentDrafts[page.id]} t={t} locked={page.locked}
                        onChange={(text, base) => { void store.saveDocument(page.id, text, [], base) }}
                        onRetry={() => { void store.retryDocument(page.id) }}
                        onDiscard={() => store.discardDocumentDraft(page.id)}
                        onSelect={(text) => {
                          void beginComment(text, 'char')
                        }} />
                    ) : (isCode(screen.body.mediaType) || (
                      (page.bodyKind === 'file' || page.bodyKind === 'mount-file') &&
                      screen.body.mediaType !== 'text/csv' && screen.body.mediaType !== 'text/html'
                    )) ? (
                        <SpaceSourceEditor reference={pageSourceReference} loadContentReferences={loadContentReferences}
                          key={`source-editor:${page.id}`}
                          pageId={page.id}
                          revisionId={page.headRevisionId}
                          title={page.title}
                          t={t}
                          text={screen.body.text}
                          draft={screen.documentDrafts[page.id]}
                          locked={page.locked || page.bodyKind === 'external'}
                          onChange={(text, base) => { void store.saveDocument(page.id, text, [], base) }}
                          onRetry={() => { void store.retryDocument(page.id) }}
                          onDiscard={() => store.discardDocumentDraft(page.id)}
                          onRewrite={(selection) => { store.requestRevision(page.id, { ...selection, unit: 'line' }) }}
                          onRun={() => {
                            if (screen.body?.kind === 'text') store.requestRevision(page.id, {
                              text: page.title, start: 0, end: screen.body.text.split('\n').length, unit: 'line', allowWrite: false,
                            })
                          }}
                          onSelect={(text) => {
                            void beginComment(text, 'line')
                          }}
                        />
                      ) : screen.body.mediaType === 'text/csv' ? (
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
                      ) : screen.body.mediaType === 'text/html' ? (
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
                            <SpaceSourceEditor reference={pageSourceReference} loadContentReferences={loadContentReferences}
                              key={`source-editor:${page.id}`}
                              onRewrite={(selection) => { store.requestRevision(page.id, { ...selection, unit: 'line' }) }}
                              pageId={page.id}
                              revisionId={page.headRevisionId}
                              title={page.title}
                              t={t}
                              text={screen.body.text}
                              draft={screen.documentDrafts[page.id]}
                              locked={page.locked || page.bodyKind === 'external'}
                              onChange={(text, base) => { void store.saveDocument(page.id, text, [], base) }}
                              onRetry={() => { void store.retryDocument(page.id) }}
                              onDiscard={() => store.discardDocumentDraft(page.id)}
                              onSelect={(text) => {
                                void beginComment(text, 'line')
                              }}
                            />
                          ) : (
                            <iframe className={css.preview} sandbox="" title={page.title} srcDoc={screen.body.text} />
                          )}
                        </>
                      ) : (
                        <SpaceDocumentEditor
                          key={`document-editor:${page.id}`}
                          loadContentReferences={loadContentReferences} onOpenReference={openContentReference}
                          reference={pageSourceReference}
                          pageId={page.id}
                          revisionId={revision?.id ?? page.headRevisionId}
                          text={screen.body.text}
                          blocks={revision?.blocks ?? []}
                          draft={screen.documentDrafts[page.id]}
                          resources={screen.resources}
                          projectReferences={snapshot?.mounts.filter(mount => mount.status === 'active').map(mount => ({
                            label: mount.label ?? t('project.root'), url: projectLink(snapshot.space.id, mount.id),
                          }))}
                          projectDirectories={screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]?.directories}
                          onBrowseProject={store.reloadProjectDirectory}
                          onOpenProject={(reference) => {
                            if (reference.spaceId !== screen.spaceId) return
                            setDestination('mounts')
                            if (reference.kind === 'directory' || reference.path === '') {
                              void store.browseProject(reference.mountId, reference.path)
                            } else {
                              void store.browseProject(reference.mountId, reference.path.split('/').slice(0, -1).join('/'))
                              void store.openProjectFile(reference.mountId, reference.path)
                            }
                          }}
                          onUpload={store.uploadResource}
                          onRewrite={(selection) => { store.requestRevision(page.id, selection) }}
                          colors={snapshot?.blockStyles ?? []}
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
                              resolveContentReference={resolveAuthorizedReference} referenceRevisions={referenceRevisions}
                              referenceDetails={referenceDetails} onOpenReference={openContentReference}
                              referenceIdentities={snapshot?.agents.map(member => ({ pageId: member.pageId, sessionId: member.sessionId,
                                name: member.name, responsibility: member.duty, icon: member.avatar.kind === 'emoji' ? member.avatar.value : null,
                                avatarUrl: member.avatar.kind === 'image' ? screen.avatars[member.avatar.blobId] : undefined }))}
                              block={block}
                              resources={screen.resources}
                              onUpload={store.uploadResource}
                              onCreatePage={(kind, title, requestId) => store.createLinkedPage(page.id, title, requestId,
                                kind === 'page' ? undefined : { viewName: t('view.table'), properties: [] })}
                              onChange={onChange}
                              pages={snapshot?.pages ?? []}
                              agents={snapshot?.agents ?? []}
                              revisions={snapshot?.revisions ?? []}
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
                  {page.organizationRole === 'wiki' ? (
                    <WikiPages
                      page={page}
                      pages={snapshot?.pages ?? []}
                      actorId={screen.actorId}
                      meta={snapshot?.pageMeta ?? []}
                      t={t}
                      onOpen={openPage}
                    />
                  ) : null}
                </div>
              )}
              <SpaceBacklinks key={page.id} groups={links} t={t} openContentReference={openContentReference}
                pageId={page.id} spaceId={page.spaceId} actorId={screen.actorId ?? 'owner'} useResource={useResource}
                onRetry={() => { void store.refresh() }} />
            </article>
          ) : null}
          {readingPage && page !== undefined && commentContext?.pageId === page.id ? <SpaceComments
            key={`${snapshot?.space.id}:${screen.actorId ?? 'owner'}:${page.id}`} open={panel === 'comments'} context={commentContext} comments={comments}
            authors={(snapshot?.principals ?? []).map((person) => {
              const agent = snapshot?.agents.find(item => item.id === person.id)
              return { id: person.id, name: person.displayName, avatar: agent?.avatar,
                src: agent?.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined }
            })}
            actorId={screen.actorId ?? 'owner'}
            canComment={snapshot?.commentablePageIds.includes(page.id) ?? false}
            canModerate={snapshot?.members.some(member => member.principalId === (screen.actorId ?? 'owner')
              && (member.role === 'owner' || member.role === 'admin')) ?? false}
            activeId={activeCommentId} actions={store} pages={snapshot?.pages ?? []} t={t}
            onSelect={openComment} onOpenPage={openPage} onClose={() => { setPanel(null) }} onNew={() => { void beginComment('page', 'page') }} /> : null}
        </div>
      </main>
      {selectedDatabaseRow !== undefined && snapshot !== null && <Sheet open title={selectedDatabaseRow.title}
        closeLabel={t('confirm.cancel')} onClose={() => { setDatabaseRow(undefined) }}
        footer={<>
          <Button size="sm" variant="ghost" onClick={() => { openPage(selectedDatabaseRow.id) }}>{t('nav.open')}</Button>
          {canManageSpace && snapshot.creatableParentPageIds.includes(selectedDatabaseRow.id) && <Button
            size="sm" variant="outline" className={css.databaseRowTrash} onClick={() => { void store.trash(selectedDatabaseRow.id) }}>{t('trash')}</Button>}
          <Button size="sm" variant="accent" onClick={() => { setDatabaseRow(undefined) }}>{t('space.shareDone')}</Button>
        </>}>
        <label className={css.databaseRowTitle}><span>{t('database.rowName')}<span className={css.databaseRowRequired} aria-hidden="true">*</span></span>
          <SpacePageTitle key={selectedDatabaseRow.id} row title={selectedDatabaseRow.title} t={t}
            label={t('database.rowName')} draft={screen.titleDrafts[selectedDatabaseRow.id]}
            onDraft={(title, expected) => { store.updateTitleDraft(selectedDatabaseRow.id, title, expected) }}
            onSave={(title, expected) => store.renamePage(selectedDatabaseRow.id, title, expected)}
            onDiscard={() => { store.discardTitleDraft(selectedDatabaseRow.id) }} />
        </label>
        <SpacePageAttributes key={selectedDatabaseRow.id} rowEditor page={selectedDatabaseRow} snapshot={snapshot}
          actions={store} cellDrafts={screen.cellDrafts} avatars={screen.avatars} t={t} onOpen={openPage} />
      </Sheet>}
      <Modal
        open={management}
        onClose={() => {
          setDestination('page')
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
                setDestination('page')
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
                setDestination('page')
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
            <Button type="submit">{t('create.action')}</Button>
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
            <Button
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
      {page === undefined ? null : (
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
            ? { description: t('space.revisionCount', { count: screen.revisionHistory.items.length }) } : {})}
          className={panel === 'history' ? landingCss.historyDrawer ?? '' : panel === 'share' ? '' : css.managementModal ?? ''}
          contentClassName={css.managementPanel ?? ''}
        >
          {panel === 'share' ? (
            <>
              {canRequestPublicLink ? <SpacePublicLink key={`${page.id}:${screen.referenceAccessVersion ?? 0}`}
                audience={audience} spaceName={snapshot?.space.title ?? ''} revisionId={page.headRevisionId} title={page.title}
                hasDraft={screen.documentDrafts[page.id] !== undefined || screen.titleDrafts[page.id] !== undefined}
                actions={publicLinkActions} t={t} /> : null}
              <details className={managementCss.sharingNamed} open={canRequestPublicLink ? undefined : true}>
                <summary>{t('space.namedSharing')}</summary>
                <ShareForm
                  key={page.id}
                  pageId={page.id}
                  people={[
                    ...(snapshot?.agents ?? []).map(item => ({ id: item.id, name: item.name })),
                    ...(snapshot?.members ?? []).map(item => ({
                      id: item.principalId,
                      name: snapshot?.principals.find(principal => principal.id === item.principalId)?.displayName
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
              <ManagementField label={t('shell.audience')} icon={<IconShareOutlineRegular size={15} />}>
                <SpaceValuePicker label={t('shell.audience')} locked={false} t={t}
                  value={audience}
                  options={(['space', 'private', 'team'] as const).map(id => ({ id, label: t(`audience.${id}`), icon: <IconShareOutlineRegular /> }))}
                  onSelect={(next) => {
                    if (next === 'space' || next === 'private' || next === 'team') void store.setAudience(next)
                  }} />
              </ManagementField>
              <ManagementField label={t('acl')} icon={<IconShareOutlineRegular size={15} />}>
                <SpaceValuePicker label={t('acl')} value={page.aclMode} locked={false} t={t}
                  options={(['inherit', 'restrict'] as const).map(id => ({ id, label: t(`acl.${id}`), icon: <IconShareOutlineRegular /> }))}
                  onSelect={(next) => { if (next === 'restrict' || next === 'inherit') void store.setAcl(next) }} />
              </ManagementField>
              {(snapshot?.agents ?? []).map((item) => {
                const granted =
                  snapshot?.grants.some(grant => grant.pageId === page.id && grant.agentId === item.id) ?? false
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
                options={(snapshot?.pages ?? []).filter(item => item.id !== page.id).map(item => ({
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
                <IconFolderOpenOutlineRegular size={15} />{t('page.upload')}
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
                  const link = (snapshot?.references ?? []).find(item => item.fromPageId === page.id)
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
              {(snapshot?.conflicts ?? [])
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
              {snapshot === null ? null : <SpacePageActivity key={page.id} snapshot={snapshot} pageId={page.id}
                avatars={screen.avatars} t={t} openPage={openPage} />}
              <h2>{t('citations')}</h2>
              {(snapshot?.citations ?? [])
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
      {workspaceNotice !== undefined && <Toast key={workspaceNotice.id} text={workspaceNotice.message} holdMs={6000}
        {...workspaceNotice.undo === undefined ? {} : { tone: 'success', actions: [{
          label: t('space.undo'),
          onClick: () => {
            const undo = workspaceNotice.undo
            if (undo === undefined) return
            setWorkspaceNotice(undefined)
            void undo().then((restored) => {
              if (!restored) setWorkspaceNotice({ id: ++workspaceNoticeId.current, message: t('space.actionError') })
            })
          },
        }] as const }} onDone={() => { setWorkspaceNotice(undefined) }} />}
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
        const target = screen.snapshot?.pages.find(item => item.id === screen.executionPageId)
        return target === undefined ? null : <HomeTaskDetails page={target} screen={screen} actions={actions} t={t}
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
        <IconAgentPresetOutlineRegular size={15} />{entries.find(model => model.id === value)?.name ?? unavailableLabel ?? (value || t('agent.chooseModel'))}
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
    {error === null && failures.length === 0 ? null : <div className={css.modelError} role="alert">
      {error === null ? null : <span>{error}</span>}
      {failures.map(failure => <span key={failure.id}>{failure.name}: {failure.message}</span>)}
      <Button size="sm" variant="ghost" disabled={loading} onClick={() => { void onRetry() }}>
        <IconRefreshOutlineRegular size={14} />{t('editor.retry')}
      </Button>
    </div>}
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
        setError(failure instanceof Error ? failure.message : String(failure))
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
    {error === null ? null : <div className={css.modelError} role="alert">
      <span>{error}</span><Button size="sm" variant="ghost" disabled={loading} onClick={() => { void reload() }}>
        <IconRefreshOutlineRegular size={14} />{t('editor.retry')}
      </Button>
    </div>}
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
          <IconDeliverDocRegular size={15} />{props.downloadLabel}
        </a>
      </div>
      <FilePreviewBody
        {...props}
        mediaType={props.preview?.mediaType ?? props.mediaType}
        data={props.preview?.data ?? props.data}
      />
      {props.previewError === undefined ? null : (
        <p className={css.error} role="alert">
          {props.previewError}
        </p>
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
          <IconBrowseOutlineRegular size={15} />{t('editor.imageExpand')}
        </Button>
        <RectSelect
          label={t('file.rect')}
          src={src}
          onSelect={(anchor, start, end) => {
            onSelect('rect', anchor, start, end)
          }}
        />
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
          />
        ) : null}
      </div>
    )
  }
  if (mediaType === 'text/html')
    return <iframe className={css.preview} sandbox="" title={title} srcDoc={decodeBase64(data)} />
  if (mediaType === 'text/csv' || mediaType.includes('csv')) return <CsvTable text={decodeBase64(data)} t={t} />
  return (
    <div>
      <p>{t('file.size', { bytes })}</p>
      <p className={css.note}>{t('file.empty')}</p>
    </div>
  )
}

function RectSelect({
  label,
  src,
  onSelect,
}: {
  readonly label: string
  readonly src?: string
  readonly onSelect: (anchor: string, start: number, end: number) => void
}) {
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null)
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  if (src === undefined) return null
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
      <img alt={label} src={src} draggable={false} />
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
    const anchor = event.target instanceof Element ? event.target.closest('a') : null
    const url = anchor?.getAttribute('href') ?? ''
    if (parseContentReferenceLink(url) === null) return
    event.preventDefault(); event.stopPropagation()
    void props.onOpenReference(url).catch((error: unknown) => { setReferenceError(error instanceof Error ? error.message : String(error)) })
  }}>
    {referenceError === null ? null : <p role="alert">{referenceError}</p>}
    <Button size="sm" variant="ghost" onClick={() => { setSource(value => !value) }}>
      <IconDeliverDocRegular size={15} />{props.t(source ? 'file.preview' : 'file.source')}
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
        <IconFolderOpenOutlineRegular size={15} />{t('cover.upload')}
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
          if (onDiscard !== undefined) void onDiscard().then(() => { setReset(value => value + 1) })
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
          <button
            key={item}
            type="button"
            aria-pressed={kind === item}
            onClick={() => {
              setKind(item)
            }}
          >
            {t(`inbox.${item}`)}
          </button>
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
      {visible.length === 0 ? (
        <p className={css.note}>{t('inbox.empty')}</p>
      ) : (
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
      <ManagementField label={t('share.person')} icon={<IconAgentPresetOutlineRegular size={15} />}>
        <SpaceValuePicker label={t('share.person')} value={person} locked={false} t={t}
          options={[...new Map(people.map(item => [item.id, item])).values()].map(item => ({
            id: item.id, label: item.name, icon: <IconAgentPresetOutlineRegular />,
          }))} onSelect={setPerson} />
      </ManagementField>
      <ManagementField label={t('share.level')} icon={<IconShareOutlineRegular size={15} />}>
        <SpaceValuePicker label={t('share.level')} value={level} locked={false} t={t}
          options={(['interact', 'edit', 'full'] as const).map(id => ({
            id, label: t(`share.${id}`), icon: <IconShareOutlineRegular />,
          }))} onSelect={(id) => { if (id === 'interact' || id === 'edit' || id === 'full') setLevel(id) }} />
      </ManagementField>
      <ManagementField label={t('share.pin')} icon={<IconClockOutlineRegular size={15} />}>
        <SpaceValuePicker label={t('share.pin')} value={pin} locked={false} t={t}
          options={[{ id: '', label: t('share.pin'), icon: <IconClockOutlineRegular /> },
            ...revisions.filter(item => item.pageId === pageId).map(item => ({
              id: item.id, label: String(item.sequence), icon: <IconClockOutlineRegular />,
            }))]} onSelect={setPin} />
        {revisionHistory?.loading === true ? <StateDot state="ongoing" /> : null}
        {revisionHistory?.error == null ? null : <p role="alert">{revisionHistory.error}
          <Button size="sm" variant="ghost" onClick={onLoadRevisions}>{t('editor.retry')}</Button></p>}
        {revisionHistory?.nextBeforeSequence == null ? null : <Button size="sm" variant="ghost"
          disabled={revisionHistory.loading} onClick={onLoadRevisions}>{t('history.more')}</Button>}
      </ManagementField>
      <ManagementField label={t('share.expiry')} icon={<IconClockOutlineRegular size={15} />}>
        <Input
          aria-label={t('share.expiry')}
          type="datetime-local"
          value={expiry}
          onChange={(event) => {
            setExpiry(event.target.value)
          }}
        />
      </ManagementField>
      <Button type="submit" size="sm">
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
    anchor={<button type="button" className={css.pageSetAnchor} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setOpen(!open); setQuery('') }}>
      {kind === 'page' ? <IconDeliverDocRegular size={15} /> : <IconAgentPresetOutlineRegular size={15} />}
      <span className={css.pageSetTags}>
        {value.length === 0 ? t('db.none') : value.map(id => <span className={css.pageSetTag} key={id}>
          {choices.find(page => page.id === id)?.title ?? t('db.unavailableValue')}
        </span>)}
      </span>
      <IconChevronDownOutlineRegular size={14} />
    </button>}
  >
    <div className={css.pageSetMenu} role="dialog" aria-label={label}>
      <Input autoFocus value={query} aria-label={t('picker.search')} placeholder={t('picker.search')}
        onChange={(event) => { setQuery(event.target.value) }} />
      <div className={css.pageSetChoices}>
        {matching.map(page => <label key={page.id} className={css.pageSetChoice}>
          <input type="checkbox" checked={value.includes(page.id)} onChange={(event) => {
            onChange(event.target.checked ? [...value, page.id] : value.filter(id => id !== page.id))
          }} />
          {kind === 'page' ? <IconDeliverDocRegular size={15} /> : <IconAgentPresetOutlineRegular size={15} />}<span>{page.title}</span>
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
    <ManagementField label={t('execution.root')} icon={<IconFolderOpenOutlineRegular size={15} />}>
      <SpaceValuePicker t={t} label={t('execution.root')} value={draft.executionRootPageId ?? ''} locked={false}
        options={[{ id: '', label: t('execution.rootExplicit'), icon: null }, ...pages.filter(page => rootPageIds.includes(page.id))
          .map(page => ({ id: page.id, label: spacePagePath(pages, page.id), icon: <IconFolderOpenOutlineRegular size={15} /> }))]}
        onSelect={(value) => { change({ executionRootPageId: value || null }) }} />
      <small>{t('execution.rootHint')}</small>
    </ManagementField>
    {(['readablePageIds', 'writablePageIds', 'searchRootIds'] as const).map((key) => {
      const label = t(key === 'readablePageIds' ? 'work.readable' : key === 'writablePageIds' ? 'work.writable' : 'work.roots')
      return <ManagementField key={key} label={label} icon={<IconFolderOpenOutlineRegular size={15} />}>
        <PageSetPicker label={label} value={draft[key]} pages={pages} t={t} onChange={(ids) => { change({ [key]: ids }) }} />
      </ManagementField>
    })}
    <ManagementField label={t('work.include')} icon={<IconFolderOpenOutlineRegular size={15} />}>
      <Switch className={css.settingSwitch} label={t('work.include')} checked={draft.includeChildren}
        onChange={(includeChildren) => { change({ includeChildren }) }} />
    </ManagementField>
    <ManagementField label={t('work.follow')} icon={<IconShareOutlineRegular size={15} />}>
      <Switch className={css.settingSwitch} label={t('work.follow')} checked={draft.followReferences}
        onChange={(followReferences) => { change({ followReferences }) }} />
    </ManagementField>
    <ManagementField label={t('work.tokens')} icon={<IconSettingsOutlineRegular size={15} />}>
      <input className={css.agentInlineInput} aria-label={t('work.tokens')} type="number" min={1}
        value={draft.maxTokens ?? ''} onChange={(event) => {
          setDraft({ ...draft, maxTokens: event.target.value === '' ? null : Number(event.target.value) })
        }} onBlur={() => { onSave({ ...draft, toolPreset }) }} />
    </ManagementField>
    <ManagementField label={t('work.instruction')} icon={<IconDeliverDocRegular size={15} />}>
      <textarea className={css.agentInlineInput} aria-label={t('work.instruction')} rows={2}
        value={draft.instruction ?? ''} onChange={(event) => { setDraft({ ...draft, instruction: event.target.value || null }) }}
        onBlur={() => { onSave({ ...draft, toolPreset }) }} />
    </ManagementField>
  </div>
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
    <ManagementField label={t('agent.createName')} icon={<IconAgentPresetOutlineRegular size={15} />}>
      <input className={css.agentInlineInput} aria-label={t('agent.createName')} aria-invalid={failed} value={value}
        readOnly={!editable || pending} {...commit}
        onChange={(event) => { actions.editMemberDraft(key, { name: event.target.value }, baseline) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
        }} />
    </ManagementField>
    {failed && <div className={css.managementActions} role="alert">
      <span>{draft.error}</span>
      <Button size="sm" variant="ghost" disabled={!editable || pending || value.trim() === ''}
        onClick={() => { save(value) }}>{t('editor.retry')}</Button>
    </div>}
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
      <ManagementField label={t('agent.duty')} icon={<IconDeliverDocRegular size={15} />}>
        <input className={css.agentInlineInput} aria-label={t('agent.duty')} value={duty}
          onChange={(event) => { setDuty(event.target.value) }} {...dutyCommit} />
      </ManagementField>
      <ManagementField label={t('agent.model')} icon={<IconAgentPresetOutlineRegular size={15} />}>
        <AgentModelPicker models={models} error={modelError} loading={modelLoading} value={modelId} t={t}
          onChange={(next) => { setModelId(next); save({ modelId: next }) }} onRetry={onReloadModels} />
      </ManagementField>
      <ManagementField label={t('agent.preset')} icon={<IconSettingsOutlineRegular size={15} />}>
        <AgentPresetPicker value={toolPreset} t={t} load={loadPermissionPresets}
          onChange={(next) => { setToolPreset(next); save({ toolPreset: next }) }} />
      </ManagementField>
      <ManagementField label={t('agent.owner')} icon={<IconChecklistOutlineRegular size={15} />}>
        <Switch className={css.settingSwitch} checked={mayOwnTasks} label={t('agent.owner')} onChange={(next) => {
          setMayOwnTasks(next); save({ mayOwnTasks: next })
        }} />
      </ManagementField>
      <ManagementField label={t('agent.share')} icon={<IconShareOutlineRegular size={15} />}>
        <SpaceValuePicker label={t('agent.share')} value={shareLevel} locked={false} t={t}
          options={(['interact', 'edit', 'full'] as const).map(id => ({ id, label: t(`share.${id}`), icon: <IconShareOutlineRegular /> }))}
          onSelect={(id) => {
            if (id === 'interact' || id === 'edit' || id === 'full') { setShareLevel(id); save({ shareLevel: id }) }
          }} />
      </ManagementField>
      <ManagementField label={t('agent.instructions')} icon={<IconDeliverDocRegular size={15} />}>
        <textarea className={css.agentInlineInput} rows={3} aria-label={t('agent.instructions')} value={instructions}
          onChange={(event) => { setInstructions(event.target.value) }} onBlur={() => { save({ instructions }) }} />
      </ManagementField>
    </div>
    <details className={css.settingsSection}>
      <summary>{t('work.title')}</summary>
      <WorkSetForm t={t} toolPreset={toolPreset} pages={pages} rootPageIds={rootPageIds} value={workSet} onSave={onWork} />
    </details>
    <details className={css.settingsSection}>
      <summary>{t('agent.collaboration')}</summary>
      <div className={css.managementFields}>
        <ManagementField label={t('agent.childName')} icon={<IconAgentPresetOutlineRegular size={15} />}>
          <input className={css.agentInlineInput} aria-label={t('agent.childName')} value={childName}
            onChange={(event) => { setChildName(event.target.value) }} />
        </ManagementField>
        <div className={css.managementActions}>
          <Button size="sm" variant="ghost" disabled={childName.trim() === ''} onClick={() => { onSpawn(childName) }}>
            <IconAgentPresetOutlineRegular size={15} />{t('agent.spawn')}
          </Button>
        </div>
        <ManagementField label={t('agent.recipient')} icon={<IconNewChatOutlineRegular size={15} />}>
          <SpaceValuePicker label={t('agent.recipient')} value={recipient} locked={false} t={t}
            options={agents.filter(item => item.id !== agent.id).map(item => ({
              id: item.id, label: item.name, icon: <IconAgentPresetOutlineRegular />,
            }))} onSelect={setRecipient} />
        </ManagementField>
        <ManagementField label={t('agent.send')} icon={<IconNewChatOutlineRegular size={15} />}>
          <input className={css.agentInlineInput} aria-label={t('agent.send')} value={message}
            onChange={(event) => { setMessage(event.target.value) }} />
        </ManagementField>
        <div className={css.managementActions}>
          <Button size="sm" variant="ghost" disabled={recipient === '' || message.trim() === ''}
            onClick={() => { onSend(recipient, message) }}><IconNewChatOutlineRegular size={15} />{t('agent.send')}</Button>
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
}: PropsRuntime<'conversation.chat.turnTail'> & SpaceInjected) {
  const screen = useSpace(value => value)
  const start = turn.start?.seq
  const end = turn.end?.seq
  const citations =
    screen.snapshot?.citations.filter(
      item =>
        item.sessionId === sessionId &&
        item.includedInPrompt &&
        start !== undefined &&
        item.sessionSeq !== null &&
        item.sessionSeq >= start &&
        (end === undefined || item.sessionSeq <= end),
    ) ?? []
  const chips = [
    ...new Map(
      citations.flatMap((item) => {
        if (item.pageId === null) return []
        const page = screen.snapshot?.pages.find(candidate => candidate.id === item.pageId)
        if (page === undefined) return []
        const revisions = screen.snapshot?.revisions ?? []
        const current = revisions.find(revision => revision.id === item.revisionId)
        const previous = current?.predecessorId == null ? undefined : revisions.find(revision => revision.id === current.predecessorId)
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
    if (typeof reader.result === 'string') done(reader.result)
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
  const [directory, setDirectory] = useState('')
  const [choices, setChoices] = useState<Awaited<ReturnType<typeof load>>>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [detachId, setDetachId] = useState<string>()
  const detach = mounts.find(mount => mount.id === detachId)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void load().then((value) => { if (active) { setChoices(value); setError(null) } }, (reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { active = false }
  }, [load, reload])
  const browse = async (enteredPath?: string): Promise<void> => {
    setBusy(true)
    try {
      const selected = await pick(enteredPath)
      if (selected !== null && await store.mountDirectory(selected.id, selected.title)) {
        setPath('')
        setReload(value => value + 1)
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  return <section className={css.managementSection}>
    <div className={css.memberList}>
      {mounts.length === 0 && <p className={css.note}>{t('space.noFolders')}</p>}
      {mounts.map(mount => <div key={mount.id} className={css.memberRow}>
        <IconFolderOpenOutlineRegular size={20} />
        <div className={css.memberName}><span>
          {mount.label ?? choices.find(item => item.id === mount.directoryWorkspaceId)?.title ?? mount.directoryWorkspaceId}
        </span>
        <small className={css.directoryPath}>{choices.find(item => item.id === mount.directoryWorkspaceId)?.path}</small>
        </div>
        <Button size="sm" variant="ghost" disabled={!canManage || busy} aria-label={`${t('mount.detach')} ${mount.label ?? mount.directoryWorkspaceId}`}
          onClick={() => { setDetachId(mount.id) }}>{t('mount.detach')}</Button>
      </div>)}
    </div>
    {mounts.length > 0 && <Button size="sm" variant="ghost" disabled={!canManage || busy}
      icon={<IconRefreshOutlineRegular size={15} />} onClick={() => {
        setBusy(true)
        setSyncResult(undefined)
        void store.syncMountedFolders().then(setSyncResult, () => { setSyncResult(false) })
          .finally(() => { setBusy(false) })
      }}>{t('space.syncFolders')}</Button>}
    {syncResult !== undefined && <p className={css.note} role="status">{t(syncResult ? 'space.foldersSynced' : 'space.actionError')}</p>}
    <form className={landingCss.mountPath} onSubmit={(event) => {
      event.preventDefault()
      if (path.trim() && canManage && !busy) void browse(path.trim())
    }}>
      <label><span>{t('space.folderPath')}</span><Input value={path} onChange={(event) => { setPath(event.target.value) }}
        placeholder={t('space.folderExample')} disabled={!canManage || busy} /></label>
      <Button size="sm" variant="primary" type="submit" disabled={!canManage || busy || !path.trim()}>{t('mount.add')}</Button>
    </form>
    <ManagementField label={t('mount.existing')} icon={<IconFolderOpenOutlineRegular size={15} />}>
      <SpaceValuePicker label={t('mount.existing')} value={directory} locked={busy || !canManage} t={t}
        options={choices.filter(item => !mounts.some(mount => mount.directoryWorkspaceId === item.id))
          .map(item => ({ id: item.id, label: `${item.title} · ${item.path}`, icon: <IconFolderOpenOutlineRegular /> }))}
        onSelect={setDirectory} />
    </ManagementField>
    <div className={css.managementActions}>
      <Button size="sm" disabled={busy || !canManage || directory === ''} onClick={() => {
        const label = choices.find(item => item.id === directory)?.title ?? null
        setBusy(true)
        void store.mountDirectory(directory, label).then((added) => {
          if (added) setDirectory('')
        }).finally(() => { setBusy(false) })
      }}><IconPlusOutlineRegular size={15} />{t('space.attachExistingFolder')}</Button>
      <Button size="sm" variant="ghost" disabled={busy || !canManage} onClick={() => { void browse() }}>
        <IconFolderOpenOutlineRegular size={15} />{t('mount.browse')}
      </Button>
    </div>
    {detach !== undefined && <Modal open onClose={() => { if (!busy) setDetachId(undefined) }}
      title={t('space.detachConfirm', { name: detach.label
        ?? choices.find(item => item.id === detach.directoryWorkspaceId)?.title ?? detach.directoryWorkspaceId })}
      closeLabel={t('confirm.cancel')} description={t('space.detachBody')}
      footer={<><Button disabled={busy} onClick={() => { setDetachId(undefined) }}>{t('confirm.cancel')}</Button>
        <Button disabled={busy} variant="outline" className={css.spaceDanger} onClick={() => {
          setBusy(true)
          void store.unmount(detach.id).then(() => { setDetachId(undefined) }, () => {
            setError(t('space.actionError'))
            setDetachId(undefined)
          }).finally(() => { setBusy(false) })
        }}>{t('mount.detach')}</Button></>} />}
    {error === null ? null : <div className={css.error} role="alert">{error}
      <Button size="sm" variant="ghost" onClick={() => { setReload(value => value + 1) }}>{t('editor.retry')}</Button>
    </div>}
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
      onSelect={(id) => { const next = choices.find(value => value === id); if (next !== undefined) void change(next) }} />
    {blocked ? <p role="status" className={css.note}>{t('record.unsaved')}</p> : null}
    <Modal open={decision !== null} onClose={() => { setDecision(null) }} className={css.modal ?? ''}
      title={t(decision === 'done' ? 'run.accept' : 'task.cancelAction')} closeLabel={t('confirm.cancel')}
      footer={<Button size="sm" disabled={busy || reason.trim() === ''} onClick={() => {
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
  const currencyNames = new Intl.DisplayNames(document.documentElement.lang || undefined, { type: 'currency' })
  return (
    <div className={css.managementFields}>
      <ManagementField label={t('task.priority')} icon={<IconChecklistOutlineRegular size={15} />}>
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
      <ManagementField label={t('task.currency')} icon={<IconChecklistOutlineRegular size={15} />}>
        <SpaceValuePicker label={t('task.currency')} value={budget?.currency ?? ''} locked={false} t={t}
          options={[{ id: '', label: t('db.none'), icon: <IconChecklistOutlineRegular /> },
            ...[...new Set([...currencies, ...(budget == null ? [] : [budget.currency])])]
              .map(currency => ({ id: currency,
                label: currencies.includes(currency) ? `${currency} · ${currencyNames.of(currency) ?? currency}` : currency,
                icon: <IconChecklistOutlineRegular /> }))]}
          onSelect={(currency) => { onSave({ budget: currency === '' ? null : { currency, amount: budget?.amount ?? 0 } }) }} />
      </ManagementField>
      <ManagementField label={t('task.amount')} icon={<IconChecklistOutlineRegular size={15} />}>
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
      <ManagementField label={t('task.collaborators')} icon={<IconAgentPresetOutlineRegular size={15} />}>
        <PageSetPicker kind="person" label={t('task.collaborators')} value={draft?.collaboratorIds ?? meta?.collaboratorIds ?? []}
          pages={collaborators} t={t} onChange={(collaboratorIds) => { onSave({ collaboratorIds }) }} />
      </ManagementField>
      <ManagementField label={t('task.output')} icon={<IconDeliverDocRegular size={15} />}>
        <SpaceValuePicker label={t('task.output')} value={meta?.outputPageId ?? ''} locked={false} t={t}
          options={[{ id: '', label: t('db.none'), icon: <IconDeliverDocRegular /> },
            ...pages.filter(page => page.id !== pageId).map(page => ({ id: page.id, label: page.title, icon: <IconDeliverDocRegular /> }))]}
          onSelect={(id) => { onSave({ outputPageId: id === '' ? null : id }) }} />
      </ManagementField>
      {meta?.cancelReason ? <ManagementField label={t('task.cancel')} icon={<IconChecklistOutlineRegular size={15} />}>
        <span>{meta.cancelReason}</span>
      </ManagementField> : null}
      {meta?.reopenReason ? <ManagementField label={t('task.reopen')} icon={<IconChecklistOutlineRegular size={15} />}>
        <span>{meta.reopenReason}</span>
      </ManagementField> : null}
      {(meta?.failedChecks.length ?? 0) > 0 ? <ManagementField label={t('task.checks')} icon={<IconChecklistOutlineRegular size={15} />}>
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
        <ManagementField label={t('db.columns')} icon={<IconDatabaseOutlineRegular size={15} />}>
          <SpaceValuePicker label={t('db.trigger')} value={propertyId} locked={false} t={t}
            options={properties.map(property => ({ id: property.id, label: property.name, icon: <IconDatabaseOutlineRegular /> }))}
            onSelect={setPropertyId} />
        </ManagementField>
        <ManagementField label={t('agent.new')} icon={<IconAgentPresetOutlineRegular size={15} />}>
          <SpaceValuePicker label={t('agent.new')} value={agentId} locked={false} t={t}
            options={agents.map(agent => ({ id: agent.id, label: agent.name, icon: <IconNewChatOutlineRegular /> }))}
            onSelect={setAgentId} />
        </ManagementField>
      </div>
      <div className={css.managementActions}>
        <Button
          size="sm" variant="ghost" disabled={propertyId === '' || agentId === ''}
          onClick={() => {
            if (propertyId !== '' && agentId !== '') onAdd(propertyId, agentId)
          }}
        >
          {t('db.trigger')}
        </Button>
      </div>
    </section>
  )
}

function WikiPages({
  page,
  pages,
  actorId,
  meta,
  t,
  onOpen,
}: {
  readonly page: PageRecord & { id: string }
  readonly pages: readonly (PageRecord & { id: string })[]
  readonly actorId: string | null
  readonly meta: readonly { pageId: string; verified: boolean }[]
  readonly t: SpaceTranslate
  readonly onOpen: (id: string) => void
}) {
  const children = pages.filter(item => item.parentId === page.id && item.lifecycle === 'active')
  const verified = meta.find(item => item.pageId === page.id)?.verified === true
  return (
    <div className={css.pageList}>
      <p>{verified ? t('wiki.verified') : t('wiki.mine')}</p>
      <h2>{t('wiki.home')}</h2>
      <button
        type="button"
        className={css.pageButton}
        aria-label={`${t('wiki.home')} ${page.id.slice(0, 8)}`}
        onClick={() => {
          onOpen(page.id)
        }}
      >
        <IconDeliverDocRegular size={16} />{page.title}
      </button>
      <h2>{t('wiki.all')}</h2>
      {children.map(child => (
        <button
          key={child.id}
          type="button"
          className={css.pageButton}
          aria-label={`${t('wiki.all')} ${child.id.slice(0, 8)}`}
          onClick={() => {
            onOpen(child.id)
          }}
        >
          <IconDeliverDocRegular size={16} />{child.title}
        </button>
      ))}
      <h2>{t('wiki.mine')}</h2>
      {children
        .filter(child => actorId !== null && child.createdBy === actorId)
        .map(child => (
          <button key={child.id} className={css.pageButton} onClick={() => { onOpen(child.id) }}>
            <IconDeliverDocRegular size={16} />{child.title}
          </button>
        ))}
    </div>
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
    <h2><IconChecklistOutlineRegular size={18} />{t('home.assigned')}</h2>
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
      onDiscardCell={actions.discardCellDraft} onOpen={setSelectedId} t={t}
      onButton={(id, propertyId) => { void actions.executePropertyButton(id, propertyId) }}
      onAddRow={() => { void actions.addCollectionRow(parentId, t('database.untitled'), undefined, 'task') }}
      assignment={{ agents: snapshot.agents.filter(agent => agent.status === 'active' && agent.mayOwnTasks),
        avatars: screen.avatars, onAssign: actions.assign, onExecute: actions.prepareRecordRun }} />
    {tasks.length <= 5 ? null : <Button size="sm" variant="ghost" onClick={() => { setExpanded(value => !value) }}>
      {expanded ? t('task.showLess') : t('task.showMore', { count: tasks.length - 5 })}
    </Button>}
    {selected === undefined ? null : <HomeTaskDetails key={selected.id} page={selected} screen={screen}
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
    <AgreementField label={t('task.objective')} icon={<IconDeliverDocRegular size={15} />} revision={meta?.revision ?? 1}
      value={draft?.request.objective ?? meta?.objective ?? ''}
      onCommit={(objective, revision, original) => {
        void actions.saveAgreement({ objective }, revision, taskId, { objective: original })
      }} />
    <AgreementField label={t('task.criteria')} icon={<IconCheckOutlineRegular size={15} />} revision={meta?.revision ?? 1}
      value={draft?.request.acceptanceCriteria ?? meta?.acceptanceCriteria ?? ''}
      onCommit={(acceptanceCriteria, revision, original) => {
        void actions.saveAgreement({ acceptanceCriteria }, revision, taskId, { acceptanceCriteria: original })
      }} />
    {draft?.status !== 'error' ? null : <div className={css.taskActions}>
      <span role="alert">{t('editor.saveFailed')}{' · '}{draft.issue === 'conflict' ? t('task.agreementConflict')
        : draft.issue === 'transport' ? t('task.agreementTransport') : draft.error ?? t('task.agreementRetry')}</span>
      <Button size="sm" variant="ghost" onClick={() => { void actions.retryAgreement(taskId) }}>
        <IconRefreshOutlineRegular size={15} />{t('editor.retry')}</Button>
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

function HomeTaskDetails({ page, screen, actions, t, onOpen, onOpenSession, requestNativeReview, useResource }: NativeReviewProps & {
  page: PageRecord & { id: string }
  screen: SpaceScreen
  actions: SpaceActions
  t: SpaceTranslate
  onOpen: (id: string) => void
  onOpenSession: (id: string) => void
}) {
  const [basis, setBasis] = useState('')
  const [blocked, setBlocked] = useState(false)
  const snapshot = screen.snapshot
  const meta = snapshot?.taskMeta.find(item => item.pageId === page.id)
  const runs = (snapshot?.runs ?? []).filter(run => run.taskPageId === page.id).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
  const active = runs.find(run => run.endedAt === null)
  const items = (snapshot?.planItems ?? []).filter(item => item.taskPageId === page.id)
  const currentItems = items.filter(item => item.planRevision === meta?.planRevision && item.countable && item.state !== 'dropped')
  const total = currentItems.reduce((sum, item) => sum + item.weight, 0)
  const accepted = currentItems.reduce((sum, item) => sum + (item.state === 'accepted' ? item.weight : 0), 0)
  return <section className={css.homeTaskDetails} aria-label={t('home.taskInstructions')}>
    <header><h3>{page.title}</h3><Button size="sm" variant="ghost" onClick={() => { onOpen(page.id) }}>
      <IconDeliverDocRegular size={15} />{t('home.openRecord')}</Button>
    <Button size="sm" variant="ghost" disabled={active !== undefined} onClick={() => {
      void actions.prepareRecordRun(page.id).then((handled) => { setBlocked(!handled) })
    }}>
      <IconPlayOutlineRegular size={15} />{t('run.start')}</Button></header>
    <p className={css.note} aria-label={t('task.path')}>{spacePagePath(snapshot?.pages ?? [], page.id)}</p>
    {blocked ? <p role="status" className={css.note}>{t('record.unsaved')}</p> : null}
    {page.kind !== 'task' ? <p className={css.note}>{t('execution.placeholder')}</p> : <>
      <div className={css.managementFields}>
        <ManagementField label={t('database.status')} icon={<IconChecklistOutlineRegular size={15} />}>
          <TaskStatusField page={page} hasRun={active !== undefined} actions={actions} t={t} />
        </ManagementField>
        <ManagementField label={t('due')} icon={<IconClockOutlineRegular size={15} />}>
          <Input type="date" aria-label={t('due')} value={page.dueAt?.slice(0, 10) ?? ''}
            onChange={(event) => { void actions.setDue(event.target.value === '' ? null : `${event.target.value}T00:00:00.000Z`, page.id) }} />
        </ManagementField>
      </div>
      <SpaceTaskBrief taskId={page.id} screen={screen} actions={actions} t={t} />
      {total === 0 ? null : <div className={css.homeTaskProgress}>
        <progress value={accepted} max={total} aria-label={t('plan.progress', { ratio: Math.round(accepted / total * 100) })} />
        <span>{t('plan.count', { done: accepted, total })}</span>
      </div>}
      {runs.length === 0 ? null : <SpaceAiReview taskId={page.id} screen={screen} t={t} actions={actions}
        openSession={onOpenSession} requestNativeReview={requestNativeReview} useResource={useResource} />}
      {active?.phase !== 'submitted' ? null : <details className={css.manualAcceptance}>
        <summary><IconChevronDownOutlineRegular size={14} />{t('native.manualAcceptance')}</summary><div className={css.homeTaskAcceptance}>
          <Input aria-label={t('run.basis')} placeholder={t('run.basis')} value={basis}
            onChange={(event) => { setBasis(event.target.value) }} />
          <Button size="sm" disabled={basis.trim() === ''} onClick={() => { void actions.accept(basis, page.id) }}>
            <IconCheckOutlineRegular size={15} />{t('run.accept')}</Button>
        </div></details>}
      <SpaceTaskAdvanced taskId={page.id} screen={screen} actions={actions} t={t} />
    </>}
    {runs.length === 0 ? null : <section className={css.homeTaskRuns} aria-label={t('run.history')}>
      <h4>{t('run.history')}</h4>
      {runs.map((run) => {
        const outcome = spaceRunLabel(run, snapshot?.acceptances ?? [], t)
        return <div key={run.id}>
          <span>{outcome}</span>
          <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
          {run.sessionId === null ? null : <Button size="sm" variant="ghost" onClick={() => {
            if (run.sessionId !== null) onOpenSession(run.sessionId)
          }}><IconNewChatOutlineRegular size={15} />{t('session.open')}</Button>}
        </div>
      })}
    </section>}
  </section>
}
