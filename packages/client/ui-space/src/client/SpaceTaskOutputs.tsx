/** Selected evidence and paged historical output versions, with exact-version navigation. */
import { useState } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { ErrorBar, Button, StateDot, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconDeliverDocRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { TaskOutputView } from '@moonweaveai/orsus-space/types'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import { spaceErrorText } from './SpaceErrorBanner.tsx'
import type { SpaceInjected } from './index.ts'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import css from './SpaceTaskPeek.module.css'

type OutputProps = Pick<SpaceInjected, 't' | 'openContentReference'>
type OutputHistoryProps = OutputProps & Pick<PropsRuntime<'main'>, 'useResource'> & {
  taskId: string
  spaceId: string
  actorId: string
  onRetry: () => void
}

/**
 * Open exact selected evidence and expose history only when requested.
 * @param props - authorized current output rows and the existing resource reader.
 * @returns selected versions followed by a collapsible, bounded history.
 */
export function SpaceTaskOutputs(props: OutputHistoryProps & { outputs: readonly TaskOutputView[] }) {
  const [history, setHistory] = useState(false)
  return <>
    <section className={css.section}><h3>{props.t('outputs.current')}</h3>
      <OutputRows {...props} items={props.outputs} />
    </section>
    <section className={css.section}>
      <Button size="sm" variant="ghost" aria-expanded={history} onClick={() => { setHistory(value => !value) }}>
        {history ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}{props.t('outputs.history')}
      </Button>
      {history ? <OutputHistory {...props} /> : null}
    </section>
  </>
}

function OutputRows({ items, t, openContentReference }: OutputProps & { items: readonly TaskOutputView[] }) {
  const [error, setError] = useState<string | null>(null)
  return <>
    {error === null ? null : <ErrorBar>{error}</ErrorBar>}
    {items.length === 0 ? <p className={css.secondary}>{t('teams.noOutputs')}</p> : <div className={css.resources}>
      {items.map(item => <button type="button" key={JSON.stringify([item.pageId, item.revisionId])} className={css.resource}
        onClick={() => {
          setError(null)
          void openContentReference(contentReferenceLink({ type: 'page', spaceId: item.spaceId, pageId: item.pageId, revisionId: item.revisionId }))
            .catch((failure: unknown) => { setError(failure instanceof Error ? spaceErrorText(failure.message, t) : t('reference.openFailed')) })
        }}><IconDeliverDocRegular size={16} /><span>{item.title}
          <small className={css.outputMetadata}>{t(item.accepted ? 'workbench.accepted' : 'workbench.candidate')}
            {' · '}{t('outputs.version', { version: item.revisionId.slice(0, 8) })}
            {item.workingCopyChanged ? ` · ${t('outputs.workingChanged')}` : ''}</small>
        </span><IconChevronRightOutlineRegular size={14} /></button>)}
    </div>}
  </>
}

function OutputHistory(props: OutputHistoryProps) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const resource = props.useResource<'team'>(teamAddress(props.spaceId, props.actorId, 'task-output-history', {
    taskId: props.taskId, ...(cursor === undefined ? {} : { cursor }),
  }))
  const page = !teamResourceDenied(resource) && resource.value?.kind === 'task-output-history' ? resource.value.value : undefined
  const nextCursor = page?.nextCursor
  return <>
    {resource.status !== 'failed' ? null : <ErrorBar>{resource.failure?.message ?? props.t('teams.loadFailed')}
      <Button size="sm" variant="ghost" onClick={props.onRetry}>{props.t('reference.retry')}</Button></ErrorBar>}
    {page === undefined ? resource.status === 'failed' ? null : <div className={css.loading}><StateDot state="ongoing" /></div>
      : <OutputRows {...props} items={page.items} />}
    <div className={css.peekActions}>
      {cursors.length === 0 ? null : <Button size="sm" variant="ghost" onClick={() => { setCursors(values => values.slice(0, -1)) }}>{props.t('outputs.previous')}</Button>}
      {nextCursor == null ? null : <Button size="sm" variant="ghost" onClick={() => { setCursors(values => [...values, nextCursor]) }}>{props.t('history.more')}</Button>}
    </div>
  </>
}
