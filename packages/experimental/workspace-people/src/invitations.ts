/**
 * Marks a stored invitation accepted once the invited member has replaced the temporary password,
 * and reconciles synthetic/placeholder identities onto canonical account members.
 */
import type { EntityPatch, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { holdingsOf, transferHoldings } from './departure.ts'
import { personEntity } from './people.ts'
import { PERSON_KIND, bump, dropPatch, putPatches, revOf, type PeopleContext, type PeopleDomain } from './support.ts'

/**
 * Reconcile synthetic `local-owner-*` and stale/merged invitation placeholder rows in `spaceId`
 * onto canonical active `'account'` members: migrates org roles, team coordinator roles, objectives,
 * and non-empty profile fields, then deletes stale `profile`, `invitation`, `removed`, and `rev` rows.
 * @param ctx - Host context with SpaceRegistry, Org, Objectives, and WorkspaceDomain.
 * @param domain - people storage domain.
 * @param spaceId - Space to reconcile.
 */
export async function reconcileSpaceIdentities(
  ctx: PeopleContext,
  domain: PeopleDomain,
  spaceId: string,
): Promise<void> {
  const activeMembers = ctx.spaceRegistry.listMembers(spaceId)
  const activeMemberIds = new Set(activeMembers.map(row => row.principalId))
  const accountMembers = activeMembers
    .map(row => ({ member: row, principal: ctx.spaceRegistry.getPrincipal(row.principalId) }))
    .filter((entry): entry is {
      readonly member: typeof activeMembers[number]
      readonly principal: NonNullable<ReturnType<typeof ctx.spaceRegistry.getPrincipal>>
    } =>
      entry.principal?.kind === 'account',
    )
  const accountOwner = accountMembers.find(entry => entry.member.role === 'owner') ?? accountMembers[0]
  const accountByEmail = new Map<string, string>()
  for (const entry of accountMembers) {
    const email = entry.principal.email?.trim().toLowerCase()
    if (email !== undefined && email !== '') accountByEmail.set(email, entry.member.principalId)
    const handle = entry.principal.handle?.trim().replace(/^@/u, '').toLowerCase()
    if (handle !== undefined && handle !== '') {
      accountByEmail.set(handle, entry.member.principalId)
      accountByEmail.set(`@${handle}`, entry.member.principalId)
      accountByEmail.set(`${handle}@users.noreply.github.com`, entry.member.principalId)
    }
  }

  // Map stale/placeholder principalId -> target canonical account principalId (or null when orphaned).
  const staleTargets = new Map<string, string | null>()

  if (accountOwner !== undefined) {
    const ownerId = accountOwner.member.principalId
    const collectLocalOwners = (id: string): void => {
      if (id.startsWith('local-owner-') && id !== ownerId) staleTargets.set(id, ownerId)
    }
    collectLocalOwners(`local-owner-${spaceId}`)
    for (const [id] of scopedTable(domain.table('profile'), spaceId).entries()) collectLocalOwners(id)
    for (const [id] of scopedTable(domain.table('invitation'), spaceId).entries()) collectLocalOwners(id)
    for (const [id] of scopedTable(domain.table('removed'), spaceId).entries()) collectLocalOwners(id)
    for (const [key] of scopedTable(domain.table('rev'), spaceId).entries()) {
      if (key.startsWith(`${PERSON_KIND}:`)) collectLocalOwners(key.slice(PERSON_KIND.length + 1))
    }
    for (const circle of ctx.org.circles(false, spaceId)) {
      if (circle.spaceId !== spaceId) continue
      for (const role of ctx.org.roles(circle.id)) {
        const open = ctx.org.assignments(role.id).find(row => row.until === undefined)
        if (open?.member.kind === 'human') collectLocalOwners(open.member.principal)
      }
    }
    for (const objective of ctx.get('objectives')?.objectives() ?? []) {
      if (objective.archived !== true && objective.spaceId === spaceId && objective.owner?.kind === 'human') {
        collectLocalOwners(objective.owner.principal)
      }
    }
  }

  const newlyJoinedAccountIds = accountMembers
    .map(entry => entry.member.principalId)
    .filter(accountId => revOf(domain, spaceId, PERSON_KIND, accountId) === 0)
  const invitationEntries = [...scopedTable(domain.table('invitation'), spaceId).entries()]
  const orphanedOpenInvites = invitationEntries.filter(
    ([, row]) => row.email.trim() === '' && !activeMemberIds.has(row.principalId),
  )
  // An account invited by its own address redeemed that invitation, never the roles prepared for an open link.
  const invitedByAddress = new Set(invitationEntries.map(([, row]) => accountByEmail.get(row.email.trim().toLowerCase())))
  const openLinkAccountIds = newlyJoinedAccountIds.filter(accountId => !invitedByAddress.has(accountId))
  const unclaimedOpenAccountId = openLinkAccountIds.length === 1 && orphanedOpenInvites.length === 1
    ? openLinkAccountIds[0]
    : undefined

  for (const [id, row] of invitationEntries) {
    const normalizedEmail = row.email.trim().toLowerCase()
    const matchedAccountId = normalizedEmail === '' ? undefined : accountByEmail.get(normalizedEmail)
    if (matchedAccountId !== undefined && id !== matchedAccountId) {
      staleTargets.set(id, matchedAccountId)
    } else if (!activeMemberIds.has(row.principalId)) {
      if (!staleTargets.has(id)) {
        staleTargets.set(id, matchedAccountId ?? (normalizedEmail === '' ? (unclaimedOpenAccountId ?? null) : null))
      }
    }
  }

  if (staleTargets.size === 0 && newlyJoinedAccountIds.length === 0) return

  const patches: EntityPatch[] = []
  const touchedAccounts = new Set<string>(newlyJoinedAccountIds)
  const droppedIds: string[] = []

  for (const [staleId, targetId] of staleTargets.entries()) {
    if (targetId !== null && targetId !== staleId) {
      const held = holdingsOf(ctx, { kind: 'human', principal: staleId }, spaceId)
      if (held.roles.length > 0 || held.teams.length > 0 || held.objectives.length > 0) {
        const transferred = await transferHoldings(
          { ctx, domain },
          spaceId,
          { roles: held.roles, teams: held.teams, objectives: held.objectives },
          { kind: 'human', principal: targetId },
        )
        patches.push(...transferred)
      }
      touchedAccounts.add(targetId)
    }
    const priorRev = revOf(domain, spaceId, PERSON_KIND, staleId)
    let hadRow = false
    const didHaveRow = (): boolean => hadRow
    await domain.transaction((tx) => {
      const profiles = scopedTxTable(tx.table('profile'), spaceId)
      const invitations = scopedTxTable(tx.table('invitation'), spaceId)
      const removed = scopedTxTable(tx.table('removed'), spaceId)
      const revs = scopedTxTable(tx.table('rev'), spaceId)

      const staleProfile = profiles.get(staleId)
      if (staleProfile !== undefined) {
        hadRow = true
        if (targetId !== null && targetId !== staleId) {
          const existingTarget = profiles.get(targetId)
          const merged = {
            ...(staleProfile.about ? { about: staleProfile.about } : {}),
            ...(staleProfile.title ? { title: staleProfile.title } : {}),
            ...(staleProfile.reportsTo ? { reportsTo: staleProfile.reportsTo } : {}),
            ...(existingTarget ?? {}),
            spaceId,
          }
          if (Object.keys(merged).some(key => key !== 'spaceId')) {
            profiles.put(targetId, merged)
          }
        }
        profiles.delete(staleId)
      }
      if (invitations.get(staleId) !== undefined) {
        hadRow = true
        invitations.delete(staleId)
      }
      if (removed.get(staleId) !== undefined) {
        hadRow = true
        removed.delete(staleId)
      }
      if (revs.get(`${PERSON_KIND}:${staleId}`) !== undefined) {
        hadRow = true
        revs.delete(`${PERSON_KIND}:${staleId}`)
      }
    })
    if (didHaveRow()) {
      droppedIds.push(staleId)
      patches.push(dropPatch(PERSON_KIND, staleId, priorRev + 2))
    }
  }

  for (const accountId of touchedAccounts) {
    await bump(domain, spaceId, PERSON_KIND, accountId)
    const entity = personEntity(ctx, domain, accountId, spaceId)
    patches.push(...putPatches(PERSON_KIND, [entity]))
  }

  if (patches.length > 0 && typeof ctx.workspaceDomain.announce === 'function') {
    ctx.workspaceDomain.announce(spaceId, patches)
  }
}

/**
 * Follow the first sign-in of invited members, including those who signed in while this plugin was not loaded. The
 * member is the actor, so the activity names the person who joined. Also reconciles synthetic and claimed placeholder
 * identities whenever Space membership or the active account identity changes.
 * @param ctx - Host context with the Space registry and the workspace domain.
 * @param domain - storage domain holding the `invitation` rows.
 * @returns a disposer that waits for an acceptance already being written.
 */
export function followInvitations(ctx: PeopleContext, domain: PeopleDomain): () => Promise<void> {
  let closed = false
  let chain: Promise<void> = Promise.resolve()
  const acceptAndReconcile = async (spaceId: string | undefined): Promise<void> => {
    const spacesToReconcile = spaceId !== undefined
      ? [spaceId]
      : ctx.spaceRegistry.listSpaces()
        .filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
        .map(space => space.id)
    for (const targetSpaceId of spacesToReconcile) {
      if (closed) return
      await reconcileSpaceIdentities(ctx, domain, targetSpaceId)
    }
    for (const [, row] of [...domain.table('invitation').entries()]) {
      if (closed) return
      if (row.state !== 'invited' || (spaceId !== undefined && row.spaceId !== spaceId)) continue
      if (!ctx.spaceRegistry.hasAcceptedInvitation(row.spaceId, row.principalId)) continue
      const actor: WorkspaceActor = { kind: 'human', id: row.principalId, spaceId: row.spaceId }
      const result = await ctx.workspaceDomain.act('acceptInvite', { id: row.principalId }, actor)
      if (!result.ok) ctx.logger.warn('An accepted invitation could not be recorded', { status: result.status })
    }
  }
  const schedule = (spaceId?: string): void => {
    chain = chain.then(() => acceptAndReconcile(spaceId)).catch((error: unknown) => {
      if (!closed) ctx.logger.warn('Accepted invitations or identity reconciliation could not be recorded', { error })
    })
  }
  const stopSpace = ctx.on('space/changed', ({ spaceId, reason }) => {
    if (reason === 'member' || reason === 'local-organization-bound') schedule(spaceId || undefined)
  })
  const stopIdentity = (ctx as PeopleContext & {
    on(event: 'orsus-account/identity-changed', listener: () => void): () => void
  }).on('orsus-account/identity-changed', () => {
    schedule()
  })
  schedule()
  return async () => {
    closed = true
    stopSpace()
    stopIdentity()
    await chain
  }
}
