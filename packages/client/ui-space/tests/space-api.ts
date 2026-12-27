/** Real SQLite workspace controller adapter shared by client interaction tests. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import SpaceRegistry from '@moonweaveai/orsus-space'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import DataTree from '@moonweaveai/orsus-data-tree'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import SpaceController from '../../../api/space-controller/src/index.ts'
import type { PermissionCatalog } from '@moonweaveai/orsus-permission-presets'
import { RemoteError, type RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'

/**
 * Mount production storage and adapt controller replies to the client's remote result envelope.
 * @param config - production controller options for the isolated test host.
 * @returns the authorized API, registry, locale catalog loader, and resource disposer.
 */
export async function api(config: ConstructorParameters<typeof SpaceController>[1] = {}): Promise<{
  api: SpaceApi & Required<Pick<SpaceApi, 'snapshotChanges'>>
  ctx: Context
  space: SpaceRegistry
  loadPermissionPresets: () => Promise<PermissionCatalog>
  dispose: () => Promise<void>
}> {
  const root = await mkdtemp(join(tmpdir(), 'orsus-space-ui-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(OrsusToolRegistry)
  const controller = new SpaceController(ctx, config)
  async function call<T>(run: () => Promise<T> | T): Promise<RemoteResult<T>> {
    try {
      return { ok: true, value: await run() }
    } catch (error) {
      if (error instanceof RemoteError) return { ok: false, error }
      return {
        ok: false,
        error: { code: 'gateway/internal', message: error instanceof Error ? error.message : 'failed', details: {} },
      } as RemoteResult<T>
    }
  }
  return {
    ctx,
    space: ctx.spaceRegistry,
    loadPermissionPresets: async () => ctx.permissionPresets.catalog(),
    dispose: async () => {
      try { await ctx.fiber.dispose() }
      finally { await rm(root, { recursive: true, force: true }) }
    },
    api: {
      applyProject: request => call(() => controller.applyProject(request)),
      applyStructuredPlan: request => call(() => controller.applyStructuredPlan(request)),
      relateTask: request => call(() => controller.relateTask(request)),
      listSpaces: request => call(() => controller.listSpaces(request)),
      createSpace: request => call(() => controller.createSpace(request)),
      renameSpace: request => call(() => controller.renameSpace(request)),
      setArchived: request => call(() => controller.setArchived(request)),
      deleteSpace: request => call(() => controller.deleteSpace(request)),
      restoreDeletedSpace: request => call(() => controller.restoreDeletedSpace(request)),
      snapshot: request => call(() => controller.snapshot(request)),
      snapshotChanges: request => call(() => controller.snapshotChanges(request)),
      createPage: request => call(() => controller.createPage(request)),
      updatePage: request => call(() => controller.updatePage(request)),
      saveMount: request => call(() => controller.saveMount(request)),
      saveText: request => call(() => controller.saveText(request)),
      visitPage: request => call(() => controller.visitPage(request)),
      readBody: request => call(() => controller.readBody(request)),
      pageRevisions: request => call(() => controller.pageRevisions(request)),
      pageRevision: request => call(() => controller.pageRevision(request)),
      readCommentAttachment: request => call(() => controller.readCommentAttachment(request)),
      uploadCommentAttachment: request => call(() => controller.uploadCommentAttachment(request)),
      addComment: request => call(() => controller.addComment(request)),
      upsertAgent: request => call(() => controller.upsertAgent(request)),
      openAgentConversation: request => call(() => controller.openAgentConversation(request)),
      transitionTask: request => call(() => controller.transitionTask(request)),
      putBlob: request => call(() => controller.putBlob(request)),
      bindings: request => call(() => controller.bindings(request)),
      project: request => call(() => controller.project(request)),
      browseProject: request => call(() => controller.browseProject(request)),
      readProject: request => call(() => controller.readProject(request)),
      openProjectPath: (request, signal) => call(() => controller.openProjectPath(request, signal)),
      downloadProject: (request, signal) => controller.downloadProject(request, signal),
      saveProject: request => call(() => controller.saveProject(request)),
      createProjectFile: request => call(() => controller.createProjectFile(request)),
      renameProjectPath: request => call(() => controller.renameProjectPath(request)),
      deleteProjectPath: request => call(() => controller.deleteProjectPath(request)),
      uploadProjectFile: request => call(() => controller.uploadProjectFile(request)),
      adopt: request => call(() => controller.adopt(request)),
      blob: request => call(() => controller.blob(request)),
      trashPage: request => call(() => controller.trashPage(request)),
      deletePage: request => call(() => controller.deletePage(request)),
      untrashPage: request => call(() => controller.untrashPage(request)),
      duplicatePage: request => call(() => controller.duplicatePage(request)),
      search: request => call(() => controller.search(request)),
      restore: request => call(() => controller.restore(request)),
      grant: request => call(() => controller.grant(request)),
      revoke: request => call(() => controller.revoke(request)),
      inviteMember: request => call(() => controller.inviteMember(request)),
      login: request => call(() => controller.login(request)),
      verifyInvitation: request => call(() => controller.verifyInvitation(request)),
      whoami: request => call(() => controller.whoami(request)),
      startRun: request => call(() => controller.startRun(request)),
      prepareRecordRun: request => call(() => controller.prepareRecordRun(request)),
      taskSessions: request => call(() => controller.taskSessions(request)),
      submitRun: request => call(() => controller.submitRun(request)),
      acceptRun: request => call(() => controller.acceptRun(request)),
      defineDatabase: request => call(() => controller.defineDatabase(request)),
      submitForm: request => call(() => controller.submitForm(request)),
      cite: request => call(() => controller.cite(request)),
      resolveConflict: request => call(() => controller.resolveConflict(request)),
      setProperty: request => call(() => controller.setProperty(request)),
      executePropertyButton: request => call(() => controller.executePropertyButton(request)),
      assignTask: request => call(() => controller.assignTask(request)),
      saveTask: request => call(() => controller.saveTask(request)),
      editBlocks: request => call(() => controller.editBlocks(request)),
      sweepTrash: request => call(() => controller.sweepTrash(request)),
      attachMount: request => call(() => controller.attachMount(request)),
      detachMount: request => call(() => controller.detachMount(request)),
      updateSettings: request => call(() => controller.updateSettings(request)),
      removeMember: request => call(() => controller.removeMember(request)),
      setRole: request => call(() => controller.setRole(request)),
      setCursor: request => call(() => controller.setCursor(request)),
      addTrigger: request => call(() => controller.addTrigger(request)),
      savePropertyDefinition: request => call(() => controller.savePropertyDefinition(request)),
      removePropertyDefinition: request => call(() => controller.removePropertyDefinition(request)),
      watchMount: request => call(() => controller.watchMount(request)),
      syncExternal: request => call(() => controller.syncExternal(request)),
      savePlan: request => call(() => controller.savePlan(request)),
      acceptPlanItem: request => call(() => controller.acceptPlanItem(request)),
      dropPlanItem: request => call(() => controller.dropPlanItem(request)),
      cancelTask: request => call(() => controller.cancelTask(request)),
      reopenTask: request => call(() => controller.reopenTask(request)),
      setAudience: request => call(() => controller.setAudience(request)),
      editComment: request => call(() => controller.editComment(request)),
      resolveComment: request => call(() => controller.resolveComment(request)),
      deleteComment: request => call(() => controller.deleteComment(request)),
      setBlockColor: request => call(() => controller.setBlockColor(request)),
      markNotices: request => call(() => controller.markNotices(request)),
      setDisplayName: request => call(() => controller.setDisplayName(request)),
      resetPassword: request => call(() => controller.resetPassword(request)),
      acquireLease: request => call(() => controller.acquireLease(request)),
      setDirty: request => call(() => controller.setDirty(request)),
      rejectPreview: request => call(() => controller.rejectPreview(request)),
      sharePage: request => call(() => controller.sharePage(request)),
      uploadPage: request => call(() => controller.uploadPage(request)),
      convertPage: request => call(() => controller.convertPage(request)),
      uncite: request => call(() => controller.uncite(request)),
      crossSpaceCopy: request => call(() => controller.crossSpaceCopy(request)),
      deleteOriginal: request => call(() => controller.deleteOriginal(request)),
      bindWorkSet: request => call(() => controller.bindWorkSet(request)),
      batch: request => call(() => controller.batch(request)),
      spawnAgent: request => call(() => controller.spawnAgent(request)),
      sendAgentMessage: request => call(() => controller.sendAgentMessage(request)),
      syncDirectory: request => call(() => controller.syncDirectory(request)),
      saveView: request => call(() => controller.saveView(request)),
      deleteView: request => call(() => controller.deleteView(request)),
    },
  }
}


/**
 * Create a real space, assigned-capable agent, and document for input-selection tests.
 * @returns the mounted controller adapter, store, and persistent fixture identities.
 */
export async function taskComposerFixture() {
  const host = await api()
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Task inputs')
  const spaceId = store.getSnapshot().spaceId!
  const agent = await host.space.upsertAgent({ spaceId, name: 'Reviewer', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await store.createPage('content', 'Private source')
  const sourceId = store.getSnapshot().pageId!
  await store.saveDocument(sourceId, 'Do not treat this body as work instructions.', [
    { id: 'paragraph', type: 'paragraph', text: 'Do not treat this body as work instructions.' },
  ])
  await store.refresh()
  return { host, store, sourceId, spaceId, agent }
}
