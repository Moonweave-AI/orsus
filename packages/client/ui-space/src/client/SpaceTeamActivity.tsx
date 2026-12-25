/** Permission-filtered activity timeline shared by Teams and member details. */
import { appLocale } from './format-locale.ts'
import { useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { EmptyState, Button, StateDot, IconCheckOutlineRegular, IconClockOutlineRegular, IconCodeOutlineRegular,
  IconDeliverDocRegular, IconEditOutlineRegular, IconNewChatOutlineRegular, IconPlayOutlineRegular,
  IconWarningOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import { teamMembers } from '@moonweaveai/orsus-space/types'
import type { SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'
import type { ActivityOrigin, ActivityViewConfig, TeamActivity, TeamMember } from '@moonweaveai/orsus-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceActivityContext } from './SpaceViewSlot.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { SpaceActivityFilters } from './SpaceActivityFilters.tsx'
import { teamActivityText } from './team-presentation.ts'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import css from './SpaceTeamActivity.module.css'

type ActivityProps = Pick<PropsRuntime<'main'>, 'useResource'> & Pick<SpaceInjected, 'openPage' | 't'> & {
  readonly members: readonly TeamMember[]
  readonly avatars: Readonly<Record<string, string>>
  readonly onRetry: () => void
  /** Opens an action's ledger origin; without it the origin is shown as plain text. */
  readonly openOrigin?: ((origin: ActivityOrigin) => void) | undefined
}

/**
 * Render authorized activity with member identities and on-demand older pages.
 * @param props - current actor, optional member and saved-view filters, shared resource reader, and navigation callbacks.
 * @returns the dated activity timeline with retained transport failures and retry.
 */
export function SpaceTeamActivity({
  spaceId, actorId, memberId, filters, actorKinds, saveFilters, targetPageIds, ...props
}: ActivityProps & {
  readonly spaceId: string
  readonly actorId: string
  readonly memberId: string | undefined
  readonly targetPageIds?: readonly string[]
  readonly filters?: ActivityViewConfig
  readonly actorKinds?: SpaceActivityContext['actorKinds']
  readonly saveFilters?: (filters: ActivityViewConfig) => Promise<boolean>
}) {
  const options = memberId === undefined ? {} : { memberId }
  const nextAddress = (cursor: string): string => teamAddress(spaceId, actorId, 'activity', { ...options, cursor })
  const address = teamAddress(spaceId, actorId, 'activity', options)
  const targets = targetPageIds === undefined ? undefined : new Set(targetPageIds)
  const matches = filters === undefined && targets === undefined ? undefined : (item: TeamActivity) =>
    (targets === undefined || item.target !== null && targets.has(item.target.pageId)) && (filters === undefined
      || matchesActivity(item, filters,
        actorKinds !== undefined && Object.hasOwn(actorKinds, item.actorId) ? actorKinds[item.actorId] : undefined))
  return <div className={css.feed}>
    {filters === undefined || saveFilters === undefined ? null : <SpaceActivityFilters key={address} filters={filters}
      members={props.members} t={props.t} save={saveFilters} />}
    <ActivityPage key={JSON.stringify([address, filters])} {...props} address={address} matches={matches}
      seen={[]} precedingDay={null} nextAddress={nextAddress} />
  </div>
}

/**
 * Draw the selected saved view's timeline through the registered Space activity slot.
 * @param props - current Space actor, saved view identity and filters, resource reader, and actions.
 * @returns the timeline and its saved filter editor.
 */
export function SpaceActivityTimeline({ viewId, ...props }: PropsRuntime<'space.activity.timeline'> & PropsLocale<'space'>) {
  return <SpaceTeamActivity key={viewId} {...props} memberId={undefined} />
}

function matchesActivity(item: TeamActivity, { actions, actors }: ActivityViewConfig, kind: 'human' | 'agent' | undefined): boolean {
  if (actions.length > 0 && !actions.includes(item.action)) return false
  if (actors.kind === 'all') return true
  if (actors.kind === 'humans') return kind === 'human'
  if (actors.kind === 'agents') return kind === 'agent'
  if (actors.memberIds.includes(item.actorId)) return true
  if (kind === undefined) return false
  return actors.memberIds.includes(`${kind}:${item.actorId}`)
}

function ActivityPage({ openOrigin, useResource, address, t, openPage, onRetry, seen, precedingDay, nextAddress, matches, members,
  avatars }:
ActivityProps & { readonly address: string
  readonly seen: readonly string[]
  readonly precedingDay: string | null
  readonly matches: ((item: TeamActivity) => boolean) | undefined
  readonly nextAddress: (cursor: string) => string }) {
  const resource = useResource<'team'>(address)
  const page = !teamResourceDenied(resource) && resource.value?.kind === 'activity' ? resource.value.value : undefined
  const [visible, setVisible] = useState(5)
  const [expanded, setExpanded] = useState(false)
  const failure = resource.status === 'failed' ? <p className={css.notice} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}
    <Button size="sm" variant="ghost" onClick={onRetry}>{t('editor.retry')}</Button></p> : null
  if (page === undefined) return failure ?? <div className={css.loading} role="status" aria-label={t('teams.loading')}><StateDot state="ongoing" /></div>
  const available = matches === undefined ? page.items : page.items.filter(matches)
  const items = available.slice(0, visible).filter(item => !seen.includes(item.id))
  const lastItem = items.at(-1)
  return <>
    {failure}
    {available.length === 0 && seen.length === 0 && (matches === undefined || page.nextCursor === null)
      ? <NoActivity t={t} /> : null}
    <ActivityRows items={items} precedingDay={precedingDay} members={members} avatars={avatars} t={t} openPage={openPage}
      openOrigin={openOrigin} />
    {expanded || (visible >= available.length && page.nextCursor === null) ? null : <div className={css.more}><Button size="sm" variant="ghost"
      onClick={() => { if (visible < available.length) setVisible(value => value + 5)
      else setExpanded(true)
      }}>{t('teams.more')}</Button></div>}
    {!expanded || page.nextCursor === null ? null : <ActivityPage key={page.nextCursor} useResource={useResource}
      address={nextAddress(page.nextCursor)} nextAddress={nextAddress} matches={matches} seen={[...seen, ...available.map(item => item.id)]}
      precedingDay={lastItem === undefined ? precedingDay : new Date(lastItem.at).toLocaleDateString(appLocale())}
      members={members} avatars={avatars} t={t} openPage={openPage} onRetry={onRetry} openOrigin={openOrigin} />}
  </>
}

function ActivityRows({ items, precedingDay, members, avatars, t, openPage, openOrigin }:
Pick<ActivityProps, 'members' | 'avatars' | 't' | 'openPage' | 'openOrigin'> & {
  readonly items: readonly TeamActivity[]
  readonly precedingDay: string | null
}) {
  return <ol className={css.timeline}>{items.map((item, index) => {
    const display = teamActivityText(item, t)
    const member = members.find(person => person.id === item.actorId)
    const day = new Date(item.at).toLocaleDateString(appLocale())
    const previous = items[index - 1]
    const previousDay = previous === undefined ? precedingDay : new Date(previous.at).toLocaleDateString(appLocale())
    const marker = activityMarker(item)
    const target = item.target
    const Icon = marker.icon
    return <li key={item.id}>
      {day === previousDay ? null : <h3 className={css.date}><time dateTime={item.at}>
        {new Date(item.at).toLocaleDateString(appLocale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</time></h3>}
      <article className={css.row} data-tone={marker.tone}>
        <div className={css.identity}><Avatar kind={member?.kind === 'human' ? 'human' : 'agent'} avatar={member?.avatar ?? { kind: 'monogram' }} name={display.actor}
          src={member?.avatar.kind === 'image' ? avatars[member.avatar.blobId] : undefined} />
        <span className={css.marker} data-tone={marker.tone} aria-hidden="true"><Icon size={12} /></span></div>
        <div className={css.content}><div className={css.header}><strong>{display.actor}</strong><span>{display.action}</span>
          <time dateTime={item.at}>{new Date(item.at).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })}</time></div>
        {display.detail === '' || display.detail === display.action ? null : <p className={css.detail}>{display.detail}</p>}
        {target === null ? null : <button type="button" className={css.resource}
          onClick={() => { openPage(target.pageId) }}>
          {target.kind === 'project-file' ? <IconCodeOutlineRegular size={14} /> : <IconDeliverDocRegular size={14} />}
          <span>{target.title}{target.relativePath === null ? null
            : <span className={css.path}>{target.relativePath}</span>}</span></button>}
        <OriginLine origin={item.origin} t={t} openOrigin={openOrigin} />
        </div>
      </article>
    </li>
  })}</ol>
}

function OriginLine({ origin, t, openOrigin }: Pick<ActivityProps, 't' | 'openOrigin'> & { readonly origin: TeamActivity['origin'] }) {
  if (origin === undefined) return null
  if (openOrigin === undefined) return <p className={css.origin}>{t('teams.activity.whyOrigin')}</p>
  return <button type="button" className={css.resource} onClick={() => { openOrigin(origin) }}>{t('teams.activity.why')}</button>
}

/**
 * Show outcomes for the open page without including operations on other pages.
 * @param props - authorized workspace snapshot, current page, identities, and navigation.
 * @returns page-scoped operation outcomes, with older retained entries available on demand.
 */
export function SpacePageActivity({ snapshot, pageId, avatars, t, openPage }: Pick<ActivityProps, 'avatars' | 't' | 'openPage'> & {
  readonly snapshot: SpaceSnapshot
  readonly pageId: string
}) {
  const [visible, setVisible] = useState(5)
  const members = teamMembers(snapshot)
  const receipts = snapshot.receipts.filter(receipt => receipt.items.some(item => item.targetId === pageId))
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
  const items = receipts.slice(0, visible).map((receipt): TeamActivity => ({
    id: receipt.id, actorId: receipt.actorId,
    actorName: snapshot.principals.find(person => person.id === receipt.actorId)?.displayName ?? receipt.actorId,
    action: receipt.operation, at: receipt.createdAt,
    detail: `${receipt.status}: ${receipt.items.filter(item => item.targetId === pageId).map(item => item.message).join(' · ')}`,
    target: null,
    result: receipt.status === 'denied' ? 'denied' : receipt.status === 'failed' ? 'refused' : 'applied',
    undoable: false,
  }))
  return <div className={css.feed}>
    {items.length === 0 ? <NoActivity t={t} /> : <ActivityRows items={items} precedingDay={null}
      members={members} avatars={avatars} t={t} openPage={openPage} />}
    {visible >= receipts.length ? null : <div className={css.more}><Button size="sm" variant="ghost"
      onClick={() => { setVisible(value => value + 5) }}>{t('teams.more')}</Button></div>}
  </div>
}

function NoActivity({ t }: Pick<ActivityProps, 't'>) {
  return <EmptyState compact illustration="history" title={t('teams.noActivity')} body={t('teams.noActivityBody')} />
}

function activityMarker(item: TeamActivity) {
  if ((item.action === 'run' || item.action === 'start-run') && item.detail === 'denied: confirm') {
    return { icon: IconClockOutlineRegular, tone: 'info' }
  }
  if (item.action === 'run-failed' || item.action === 'approval-rejected' || /(?:failed|denied): /u.test(item.detail)) {
    return { icon: IconWarningOutlineRegular, tone: 'error' }
  }
  if (item.action === 'accept' || item.action === 'human-task-accept' || item.action === 'approval-approved') {
    return { icon: IconCheckOutlineRegular, tone: 'success' }
  }
  if (item.action === 'collaborator-message' || item.action === 'agent-reply') return { icon: IconNewChatOutlineRegular, tone: 'info' }
  if (item.action === 'run-starting' || item.action === 'run-running' || item.action === 'start-run') return { icon: IconPlayOutlineRegular, tone: 'neutral' }
  if (item.action === 'edit' || item.action === 'update-page' || item.action === 'append-revision' || item.action === 'write-page') return { icon: IconEditOutlineRegular, tone: 'neutral' }
  return { icon: IconClockOutlineRegular, tone: 'neutral' }
}
