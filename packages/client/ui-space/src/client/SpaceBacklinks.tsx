/** Source-grouped backlinks and separately disclosed system usage. */
import { useState, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { ErrorBar, Button, StateDot, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceSnapshot } from '@moonweaveai/orsus-space/types'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import { spaceErrorText } from './SpaceErrorBanner.tsx'
import type { SpaceInjected } from './index.ts'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { relationTargetLink } from './relation-navigation.ts'
import css from './SpaceBacklinks.module.css'

type Group = NonNullable<SpaceSnapshot['referenceSources']>[number]
type BacklinkProps = Pick<SpaceInjected, 't' | 'openContentReference'> & Pick<PropsRuntime<'main'>, 'useResource'> & {
  groups: readonly Group[]
  pageId: string
  spaceId: string
  actorId: string
  onRetry: () => void
}

/**
 * Present permission-filtered source groups without counting registrations as source pages.
 * @param props - server-owned groups and existing exact-reference navigation.
 * @returns bounded source rows with expandable relation details and system usage.
 */
export function SpaceBacklinks(props: BacklinkProps) {
  const [history, setHistory] = useState(false)
  const controls = <Button variant="ghost" size="sm" onClick={() => { setHistory(value => !value) }}>
    {props.t(history ? 'page.referenceCurrent' : 'page.referenceHistory')}
  </Button>
  return history ? <HistoricalBacklinks {...props} controls={controls} /> : <BacklinkBody {...props} controls={controls} />
}

function HistoricalBacklinks(props: BacklinkProps & { controls: ReactNode }) {
  const resource = props.useResource<'team'>(teamAddress(props.spaceId, props.actorId, 'reference-sources', { pageId: props.pageId }))
  const groups = !teamResourceDenied(resource) && resource.value?.kind === 'reference-sources' ? resource.value.value : undefined
  return <>
    {resource.status !== 'failed' ? null : <ErrorBar>{resource.failure?.message ?? props.t('teams.loadFailed')}
      <Button variant="ghost" size="sm" onClick={props.onRetry}>{props.t('reference.retry')}</Button></ErrorBar>}
    {groups === undefined ? <>{props.controls}{resource.status !== 'failed' ? <StateDot state="ongoing" /> : null}</>
      : <BacklinkBody {...props} groups={groups} />}
  </>
}

function BacklinkBody({ groups, t, openContentReference, controls }: Pick<SpaceInjected, 't' | 'openContentReference'> & {
  groups: readonly Group[]
  controls: ReactNode
}) {
  const [system, setSystem] = useState(false)
  const [limit, setLimit] = useState(5)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const visible = groups.map(group => ({ ...group, relations: group.relations.filter(relation => system
    ? relation.kind === 'input' || relation.kind === 'output' : relation.kind !== 'input' && relation.kind !== 'output') }))
    .filter(group => group.relations.length > 0)
  const [relationLimit, setRelationLimit] = useState(5)
  if (groups.length === 0) return controls
  return <footer className={css.backlinks}>
    <div className={css.heading}><h2>{t(system ? 'page.referenceUsage' : 'page.backlinks')} <span>{visible.length}</span></h2>
      <Button variant="ghost" size="sm" onClick={() => { setSystem(value => !value); setLimit(5); setExpanded(null) }}>
        {t(system ? 'page.backlinks' : 'page.referenceUsage')}
      </Button>
      {controls}
    </div>
    {error === null ? null : <ErrorBar>{error}</ErrorBar>}
    {visible.length === 0 ? <p className={css.empty}>{t('page.noReferences')}</p> : visible.slice(0, limit).map((group) => {
      const key = JSON.stringify([group.fromSpaceId, group.fromPageId])
      return <section key={key} className={css.source}>
        <div className={css.sourceHeading}>
          <Button variant="ghost" size="sm" onClick={() => {
            setError(null)
            void openContentReference(contentReferenceLink({ type: 'page', spaceId: group.fromSpaceId, pageId: group.fromPageId }))
              .catch((failure: unknown) => { setError(failure instanceof Error ? spaceErrorText(failure.message, t) : t('reference.openFailed')) })
          }}>{group.title}</Button>
          <Button variant="ghost" size="sm" aria-expanded={expanded === key} onClick={() => { setExpanded(value => value === key ? null : key); setRelationLimit(5) }}>
            {t(group.relations.length === 1 ? 'page.referenceCount.one' : 'page.referenceCount',
              { count: group.relations.length })}
            {expanded === key ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          </Button>
        </div>
        {expanded !== key ? null : <div className={css.versions}>{group.relations.slice(0, relationLimit).map(relation => <Button
          key={relation.relationId}
          size="sm" variant="ghost" onClick={() => {
            setError(null)
            void Promise.resolve().then(() => openContentReference(relationTargetLink(relation)))
              .catch((failure: unknown) => { setError(failure instanceof Error ? spaceErrorText(failure.message, t) : t('reference.openFailed')) })
          }}>{t(`page.relation.${relation.kind}`)} · {relation.pin === 'head' ? t('page.followHead')
            : t('outputs.version', { version: relation.pin.slice(0, 8) })}
          {' · '}{t(relation.claims.length === 1 ? 'page.registrationCount.one' : 'page.registrationCount',
            { count: relation.claims.length })}
          {relation.claims.some(claim => claim.owner.kind === 'legacy') ? ` · ${t('page.referenceLegacy')}` : ''}
          {relation.anchor === null ? '' : ` · ${t('page.referenceAnchor', { anchor: relation.anchor.slice(0, 12) })}`}</Button>)}
        {relationLimit >= group.relations.length ? null : <Button variant="ghost" size="sm"
          onClick={() => { setRelationLimit(value => value + 5) }}>{t('teams.more')}</Button>}
        </div>}
      </section>
    })}
    {visible.length <= limit ? null : <Button size="sm" variant="ghost" onClick={() => { setLimit(value => value + 5) }}>{t('teams.more')}</Button>}
  </footer>
}
