/**
 * Host owner of the `skillFolders` Remote namespace: which project folders may load their skills. Owner session only,
 * and no setting or tool reaches it, so only a person grants trust.
 *
 * @module @moonweaveai/orsus-api-settings-controller/src/skill-folders.ts
 */

import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { resolveAgentsHome, resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import { projectSkillFolder, TrustedFolders, type ProjectSkillFolder } from '@moonweaveai/orsus-skill-filesystem'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type {} from '@moonweaveai/orsus-workspace'
import { requireOwner } from './owner.ts'
import type { SkillFoldersView } from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host owner of the `skillFolders` Remote namespace. */
    skillFoldersController: SkillFoldersController
  }
}

/** Host service backing the generated `ctx.remote.skillFolders` namespace. */
export class SkillFoldersController extends TypertRemoteService {
  private readonly orsusHome = resolveOrsusHome()
  private readonly trusted = new TrustedFolders(this.orsusHome)

  /** @param ctx - Host context where the Workspace registry may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'skillFoldersController', { namespace: 'skillFolders' })
  }

  /**
   * Read the trusted folders and the Workspace folders whose project skills are not loaded.
   * @returns both lists; a Workspace inside a repository appears as its project root.
   * @throws RemoteError when the caller is not the owner or the trust list is unreadable.
   */
  @Remote
  async list(): Promise<SkillFoldersView> {
    this.owner()
    return await this.guard(() => this.view())
  }

  /**
   * Allow one listed folder to load its project skills.
   * @param folder - an `untrusted` folder as {@link list} returned it.
   * @returns the lists after the change.
   * @throws RemoteError when the caller is not the owner, the folder is not offered, or it cannot be stored.
   */
  @Remote
  async trust(folder: string): Promise<SkillFoldersView> {
    this.owner()
    return await this.guard(async () => {
      if (!(await this.view()).untrusted.some(entry => entry.folder === folder)) {
        throw new RemoteError('skill-folders/rejected', `"${folder}" is not a Workspace folder with skills awaiting trust.`, {})
      }
      await this.trusted.add(folder)
      return await this.changed()
    })
  }

  /**
   * Stop loading the skills of a trusted folder.
   * @param folder - a `trusted` folder as {@link list} returned it.
   * @returns the lists after the change.
   * @throws RemoteError when the caller is not the owner or the list cannot be stored.
   */
  @Remote
  async withdraw(folder: string): Promise<SkillFoldersView> {
    this.owner()
    return await this.guard(async () => {
      await this.trusted.remove(folder)
      return await this.changed()
    })
  }

  /** Make every filesystem skill provider read the list again before the next catalog. */
  private async changed(): Promise<SkillFoldersView> {
    this.ctx.emit('skill-filesystem/reload')
    return await this.view()
  }

  private async view(): Promise<SkillFoldersView> {
    const folders = await this.trusted.list()
    const userSkillDirs = [join(this.orsusHome, 'skills'), join(resolveAgentsHome(), 'skills')]
    const trusted = await Promise.all(folders.map(async folder =>
      ({ folder, skills: (await projectSkillFolder(folder, userSkillDirs))?.skills ?? [] })))
    const found = new Map<string, ProjectSkillFolder>()
    for (const workspace of this.ctx.get('workspaceRegistry')?.list() ?? []) {
      const project = await projectSkillFolder(workspace.path, userSkillDirs)
      if (project !== undefined && !folders.includes(project.folder)) found.set(project.folder, project)
    }
    return { trusted, untrusted: [...found.values()] }
  }

  private owner(): void {
    requireOwner(this.ctx, 'skill-folders/forbidden', 'Folders are trusted from the owner session.')
  }

  private async guard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError('skill-folders/rejected', (error as Error).message, {}, { cause: error })
    }
  }
}

export default SkillFoldersController
