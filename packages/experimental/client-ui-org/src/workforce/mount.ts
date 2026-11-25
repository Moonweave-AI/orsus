/** Source-safe Workforce browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId, NavigationDestination } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { EmptyHeroPresentation } from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { loadCapabilityOptions } from './capability-options.ts'
import { Workforce, type WorkforceInjected } from './Workforce.tsx'
import { WorkforceAttention } from './WorkforceAttention.tsx'
import { WorkforceCreator, type WorkforceCreatorRequest } from './WorkforceCreator.tsx'
import { OffboardingApprovalCard } from './OffboardingApprovalCard.tsx'
import { Members } from './Members.tsx'
import { ResidentsIcon } from './ResidentsIcon.tsx'
import { WorkforceIcon } from './WorkforceIcon.tsx'
import { en, NS, zh, type WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceHiringRole, WorkforceRequisitionReviewRequest } from './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Workforce copy. */
    'workforce': WorkforceKey
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Open a fresh hiring Creator draft.
     * @param role - optional vacancy to prefill and mention in the draft prompt.
     * @returns whether an active Space member could request the draft.
     */
    uiHireAgent(role?: WorkforceHiringRole): boolean
    /**
     * Open the charter editor and review in a fresh native Conversation.
     * @param request - resident, draft prompt, workspace preset, and return destination.
     */
    uiOpenResidentCharterDraft(request: {
      readonly residentId: string
      readonly prompt: string
      readonly presetId: string
      readonly source?: NavigationDestination | undefined
    }): void
    /** Authorized navigation from an Inbox requisition to its native review Session. */
    uiWorkforceRequisitionReview: {
      /** @param inboxItemId - matching approval item in the active Space.
       * @returns whether the Session opened.
       */
      openInboxItem(inboxItemId: string): Promise<boolean>
    }
  }
}

/** Main panel id of the Workforce page. */
export const PANEL_ID = 'workforce' as MainPanelId

/** Main panel id of the Members & Agents directory. */
export const RESIDENTS_PANEL_ID = 'org-residents' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `workforcePage` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.workforcePage']

const charterDraftHero: EmptyHeroPresentation = {
  en: { title: en['creator.charterTitle'], description: en['creator.charterDescription'], suggestions: [] },
  zh: { title: zh['creator.charterTitle'], description: zh['creator.charterDescription'], suggestions: [] },
}

const offboardingHero: EmptyHeroPresentation = {
  en: { title: en['workforce.startOffboarding'], description: en['creator.offboardingDescription'], suggestions: [] },
  zh: { title: zh['workforce.startOffboarding'], description: zh['creator.offboardingDescription'], suggestions: [] },
}

function hiringCopy(copy: typeof en, vacancy: boolean): EmptyHeroPresentation['en'] {
  return {
    title: copy['creator.hireTitle'],
    description: copy['creator.hireDescription'],
    suggestions: vacancy ? [] : (['research', 'support', 'qa'] as const).map(id => ({
      id,
      label: copy[`creator.hireExample.${id}`],
      description: copy[`creator.hireExample.${id}.description`],
      prompt: `${copy['creator.hirePrompt']}\n\n${copy[`creator.hireExample.${id}`]}`,
    })),
  }
}

/**
 * Register the dictionary, the Workforce and Residents main panels, and their sidebar entries.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerWorkforce(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: workforce dictionaries')
  const t = ctx.locale.bind(NS)
  const port = ctx.get('remote.workforcePage') as WorkforcePort
  const reviewSessions = new Set<string>()
  const requisitionReviews = new Set<string>()
  const creatorSessions = new Map<string, { request: WorkforceCreatorRequest; revision: number }>()
  const charterSessions = new Map<string, CharterSession>()
  ctx.effect(() => ctx.provide('uiOpenResidentCharterDraft', ({ residentId, prompt, presetId, source }) => {
    const workspace = ctx.get('uiWorkspace')
    const access = ctx.uiSpaceMemberAccess.getSnapshot()
    if (workspace === undefined || access.signal === undefined || access.signal.aborted) return
    workspace.startSession(undefined, {
      prompt, agentPreset: presetId, emptyHero: charterDraftHero,
      ...(source === undefined ? {} : { source }),
      onPrepared: (sessionId: SessionId) => {
        if (access.signal?.aborted === false) charterSessions.set(sessionId, { residentId, revision: access.revision })
      },
    })
  }), 'client-ui-org: native charter draft')
  const attentionListeners = new Set<() => void>()
  let attentionRevision = 0
  const refreshAttention = (): void => {
    attentionRevision += 1
    for (const listener of attentionListeners) listener()
  }
  const subscribeAttention = (listener: () => void): (() => void) => {
    attentionListeners.add(listener)
    return () => { attentionListeners.delete(listener) }
  }
  const getAttentionRevision = (): number => attentionRevision
  let restoredRequisition: string | undefined
  let restoredResident: string | undefined
  const openRequisitionReview = async (request: WorkforceRequisitionReviewRequest): Promise<boolean> => {
    const workspace = ctx.get('uiWorkspace')
    const access = ctx.uiSpaceMemberAccess.getSnapshot()
    if (workspace === undefined || port.openRequisitionReview === undefined
      || access.signal === undefined || access.signal.aborted) return false
    try {
      const result = await port.openRequisitionReview(request, access.signal)
      if (!result.ok || access.signal.aborted) return false
      const { sessionId, requisitionId, role } = result.value
      const layout = ctx.get('layout')
      requisitionReviews.add(sessionId)
      workspace.openSession(sessionId as Parameters<typeof workspace.openSession>[0], {
        label: t('requisition.decisionFor', { role }),
        ...(layout === undefined ? {} : { source: {
          id: `${PANEL_ID}:${requisitionId}`,
          label: t('panel'),
          restore: () => { restoredRequisition = requisitionId; layout.selectPanel(PANEL_ID) },
        } }),
      })
      return true
    } catch (_error) {
      return false
    }
  }
  ctx.effect(() => ctx.provide('uiWorkforceRequisitionReview', {
    openInboxItem: (id: string) => openRequisitionReview({ kind: 'inbox', id }),
  }), 'client-ui-org: native requisition review')
  const openCreator = (request: WorkforceCreatorRequest, prompt: string, label: string, source?: NavigationDestination): boolean => {
    const workspace = ctx.get('uiWorkspace')
    const layout = ctx.get('layout')
    const access = ctx.uiSpaceMemberAccess.getSnapshot()
    if (workspace === undefined || access.signal === undefined || access.signal.aborted) return false
    const restore = (): void => {
      restoredResident = request.kind === 'offboarding' ? request.residentId : undefined
      layout?.selectPanel(PANEL_ID)
    }
    workspace.startSession(undefined, {
      prompt,
      label,
      fresh: true,
      emptyHero: request.kind === 'hire' ? {
        en: hiringCopy(en, request.role !== undefined),
        zh: hiringCopy(zh, request.role !== undefined),
      } : offboardingHero,
      ...(source !== undefined ? { source } : layout === undefined ? {} : { source: { id: PANEL_ID, label: t('panel'), restore } }),
      onPrepared: (sessionId: SessionId) => {
        if (access.signal?.aborted !== false) return
        creatorSessions.set(sessionId, { request, revision: access.revision })
      },
    })
    return true
  }
  const openHiringCreator = (role?: WorkforceHiringRole): boolean => openCreator(
    { kind: 'hire', ...(role === undefined ? {} : { role }) },
    role === undefined ? t('creator.hirePrompt') : t('creator.hireRolePrompt', { role: role.name, circle: role.circleName, purpose: role.purpose }),
    t('requisition.new'),
  )
  ctx.effect(() => ctx.provide('uiHireAgent', openHiringCreator), 'client-ui-org: native hiring draft')
  const injected = (): WorkforceInjected => {
    const workspace = ctx.get('uiWorkspace')
    const layout = ctx.get('layout')
    const initialResidentId = restoredResident
    const initialRequisitionId = restoredRequisition
    return {
      port,
      refreshAttention,
      initialResidentId,
      initialRequisitionId,
      openHiringCreator: workspace === undefined ? undefined : () => openHiringCreator(),
      ...(initialResidentId === undefined ? {} : { initialTab: 'offboarding' as const }),
      onRestore: () => {
        if (restoredResident === initialResidentId) restoredResident = undefined
        if (restoredRequisition === initialRequisitionId) restoredRequisition = undefined
      },
      openOffboardingCreator: workspace === undefined ? undefined : (resident) => {
        const label = t('workforce.startOffboarding')
        openCreator({ kind: 'offboarding', ...(resident === undefined ? {} : { residentId: resident.residentId }) },
          resident === undefined ? t('creator.offboardingPrompt') : t('creator.offboardingResidentPrompt', { name: resident.name }), label)
      },
      openRequisitionCreator: workspace === undefined || port.openRequisitionReview === undefined ? undefined : row =>
        openRequisitionReview({ kind: 'requisition', id: row.id }),
      openApprovalSession: workspace === undefined || ctx.get('approvalDecisionCard') === undefined ? undefined : (sessionId, residentId) => {
        reviewSessions.add(sessionId)
        workspace.openSession(sessionId as Parameters<typeof workspace.openSession>[0], {
          ...(layout === undefined ? {} : { source: {
            id: `${PANEL_ID}:${residentId}:offboarding`,
            label: t('offboarding.openNativeApproval'),
            restore: () => { restoredResident = residentId; layout.selectPanel(PANEL_ID) },
          } }),
        })
      },
      loadCapabilities: signal => loadCapabilityOptions(ctx, signal),
      openDraft: workspace === undefined ? undefined : (prompt, presetId) => {
        workspace.startSession(undefined, {
          prompt,
          agentPreset: presetId,
          ...(layout === undefined ? {} : { source: { id: PANEL_ID, label: t('panel'), restore: () => { layout.selectPanel(PANEL_ID) } } }),
        })
      },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Workforce))
  ctx.inject(['slots', 'uiSpaceMemberAccess', 'approvalDecisionCard'], scope => scope.slots.inject('conversation.input.dock', () => scope.slots.register({
    name: 'conversation.input.dock', id: 'workforce-offboarding-approval', order: 35, locale: NS,
    inject: (sessionId: string) => ({
      port, sessionId, knownApproval: reviewSessions.has(sessionId), memberAccess: scope.uiSpaceMemberAccess,
      DecisionCard: scope.approvalDecisionCard, refreshAttention,
    }),
  }, OffboardingApprovalCard)))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'workforce-creator', order: 34, locale: NS,
    inject: (sessionId: string) => {
      const bound = creatorSessions.get(sessionId)
      return {
        request: bound?.request, membershipRevision: bound?.revision, sessionId, knownReview: requisitionReviews.has(sessionId),
        port, memberAccess: ctx.uiSpaceMemberAccess, refreshAttention,
        loadCapabilities: (signal: AbortSignal) => loadCapabilityOptions(ctx, signal),
      }
    },
  }, WorkforceCreator))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'resident-charter-creator', order: 34,
    children: { 'resident.charter.creator': { kind: 'single', scope: 'root' } },
    inject: (sessionId: string) => ({ charter: charterSessions.get(sessionId), memberAccess: ctx.uiSpaceMemberAccess }),
  }, CharterDock))
  ctx.effect(() => ctx.uiSpaceMemberAccess.subscribe(() => {
    const { revision } = ctx.uiSpaceMemberAccess.getSnapshot()
    for (const [sessionId, creator] of creatorSessions) {
      if (creator.revision !== revision) creatorSessions.delete(sessionId)
    }
    for (const [sessionId, charter] of charterSessions) {
      if (charter.revision !== revision) charterSessions.delete(sessionId)
    }
  }), 'client-ui-org: clear stale Creator bindings')
  let restoreSelection: string | undefined
  const restoreMember = (): string | undefined => {
    const id = restoreSelection
    restoreSelection = undefined
    return id
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: RESIDENTS_PANEL_ID, locale: NS,
    children: {
      'resident.profile.directory': { kind: 'single', scope: 'root' },
      'org.templates.directory': { kind: 'single', scope: 'root' },
    },
    inject: () => {
      const workspace = ctx.get('uiWorkspace')
      const layout = ctx.get('layout')
      const revealRole = ctx.get('uiRevealOrgRole')
      const fromMember = (key: string) => layout === undefined ? undefined : {
        id: `${RESIDENTS_PANEL_ID}:${key}`,
        label: t('nav.residents'),
        restore: () => { restoreSelection = key; layout.selectPanel(RESIDENTS_PANEL_ID) },
      }
      return {
        port,
        memberAccess: ctx.uiSpaceMemberAccess,
        restoreMember,
        openSession: workspace === undefined ? undefined : (id: string, key: string) => {
          const source = fromMember(key)
          workspace.openSession(id as Parameters<typeof workspace.openSession>[0], source === undefined ? undefined : { source })
        },
        openDraft: workspace === undefined ? undefined : (prompt: string, presetId: string, key: string, residentId: string) => {
          const source = fromMember(key)
          ctx.uiOpenResidentCharterDraft({ prompt, presetId, residentId, source })
        },
        openOffboarding: workspace === undefined ? undefined : (residentId: string, name: string, key: string) => {
          openCreator({ kind: 'offboarding', residentId }, t('creator.offboardingResidentPrompt', { name }),
            t('workforce.startOffboarding'), fromMember(key))
        },
        showInOrganization: revealRole === undefined ? undefined : (residentId: string) => { revealRole({ residentId }) },
        openRole: revealRole === undefined ? undefined : (roleId: string) => { revealRole({ roleId }) },
        openMembers: ctx.get('uiSpaceNavigateSetup') === undefined ? undefined : () => { ctx.get('uiSpaceNavigateSetup')?.('members') },
        openHiring: layout === undefined ? undefined : () => {
          if (!openHiringCreator()) layout.selectPanel(PANEL_ID)
        },
      }
    },
  }, Members))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 9, locale: NS, label: () => t('panel'),
  }, WorkforceIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: PANEL_ID,
    inject: () => ({ port, access: ctx.uiSpaceMemberAccess, subscribe: subscribeAttention, getRevision: getAttentionRevision }),
  }, WorkforceAttention))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: RESIDENTS_PANEL_ID, order: 9, locale: NS, label: () => t('nav.residents'),
  }, ResidentsIcon))
}

interface CharterSession {
  readonly residentId: string
  readonly revision: number
}

function CharterDock({ charter, memberAccess, renderSlot }: PropsRenderSlots<'resident.charter.creator'> & {
  readonly charter: CharterSession | undefined
  readonly memberAccess: ClientContext['uiSpaceMemberAccess']
}): ReactNode {
  const subscribe = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const getSnapshot = useCallback(() => memberAccess.getSnapshot(), [memberAccess])
  const access = useSyncExternalStore(subscribe, getSnapshot)
  if (charter?.revision !== access.revision || access.signal === undefined || access.signal.aborted) return null
  return renderSlot('resident.charter.creator', { residentId: charter.residentId, accessSignal: access.signal })
}
