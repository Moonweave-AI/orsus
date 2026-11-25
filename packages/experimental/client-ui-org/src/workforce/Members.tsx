/** People and residents in the current Space. */
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import { Avatar, AvatarStack, Button, EmptyState, IconChevronDownOutlineRegular, IconPlusOutlineRegular, Input, PageFrame, Pill, SegmentedControl, Sheet, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { failureKey, formatDate, OFFBOARDABLE, STATE_TONE, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceMemberView } from './types.ts'
import css from './Workforce.module.css'
import { MemberAccessDetails } from './MemberAccessDetails.tsx'

type Kind = 'all' | WorkforceMemberView['kind']
type Layout = 'cards' | 'table'
type Load = { readonly rows?: readonly WorkforceMemberView[]; readonly failure?: WorkforceKey }

interface MembersProps extends PropsRenderSlots<'resident.profile.directory' | 'org.templates.directory'> {
  readonly t: WorkforceTranslate
  readonly port: WorkforcePort
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly openSession?: ((id: string, key: string) => void) | undefined
  readonly openDraft?: ((prompt: string, presetId: string, key: string, residentId: string) => void) | undefined
  readonly openOffboarding?: ((residentId: string, name: string, key: string) => void) | undefined
  readonly showInOrganization?: ((residentId: string) => void) | undefined
  readonly openRole?: ((roleId: string) => void) | undefined
  readonly restoreMember?: (() => string | undefined) | undefined
  readonly openMembers?: (() => void) | undefined
  readonly openHiring?: (() => void) | undefined
}

/**
 * Present the directory only for the active Space member lease.
 * @param props - current directory services and navigation.
 * @returns filtered directory and member details.
 */
export function Members(props: MembersProps): ReactNode {
  const access = useSyncExternalStore(props.memberAccess.subscribe, props.memberAccess.getSnapshot)
  if (access.signal === undefined || access.signal.aborted) return <p role="status">{props.t('error.unauthenticated')}</p>
  return <Directory key={access.revision} {...props} signal={access.signal} />
}

function Directory({
  port, t, signal, openSession, openDraft, openOffboarding, showInOrganization, openRole,
  restoreMember, openHiring, openMembers, renderSlot,
}: MembersProps & { readonly signal: AbortSignal }): ReactNode {
  const [load, setLoad] = useState<Load>({})
  const [attempt, setAttempt] = useState(0)
  const [layout, setLayout] = useState<Layout>('cards')
  const [kind, setKind] = useState<Kind>('all')
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [circleId, setCircleId] = useState('')
  const [selection, setSelection] = useState(restoreMember ?? (() => undefined))
  useEffect(() => {
    const controller = new AbortController()
    const request = AbortSignal.any([controller.signal, signal])
    const fail = (failure: WorkforceKey) => { setLoad(previous => ({ ...previous, failure })) }
    const read = port.listMembers
    if (read === undefined) {
      fail('error.transport')
      return
    }
    void read.call(port, request).then((value) => {
      if (request.aborted) return
      if (value.ok) setLoad({ rows: value.value })
      else fail(failureKey(value.error))
    }, (error) => {
      if (!request.aborted) fail(transportFailureKey(error))
    })
    return () => { controller.abort() }
  }, [port, attempt, signal])
  const rows = load.rows ?? []
  const circles = [...new Map(rows.flatMap(row => row.circles).map(circle => [circle.id, circle])).values()]
  const states = [...new Set(rows.map(row => row.state))]
  const active = (row: WorkforceMemberView): boolean => status === '' || status === row.state
  const needle = query.trim().toLocaleLowerCase()
  const filtered = rows.filter(row => (kind === 'all' || row.kind === kind) && active(row)
    && (circleId === '' || row.circles.some(circle => circle.id === circleId))
    && [row.name, row.role, ...row.circles.map(circle => circle.name)].some(value => value.toLocaleLowerCase().includes(needle)))
  const selected = rows.find(row => memberKey(row) === selection)
  const selectedResidentId = selected?.residentId
  const loadActivation = useCallback(async (requestSignal: AbortSignal) => {
    if (selectedResidentId === undefined) return null
    const result = await port.listResidents(AbortSignal.any([signal, requestSignal]))
    if (!result.ok) throw result.error
    const resident = result.value.find(row => row.residentId === selectedResidentId)
    if (resident?.state !== 'probation' || resident.probation?.passed !== true) return null
    const { evaluated, passRate, safetyPassed } = resident.probation
    const complete = port.completeProbation?.bind(port)
    if (resident.canManageLifecycle !== true || safetyPassed !== true || complete === undefined) return {}
    return {
      retry: async (retrySignal: AbortSignal): Promise<boolean> => {
        const lease = AbortSignal.any([signal, retrySignal])
        const settled = await complete({ residentId: selectedResidentId, result: { evaluated, passRate, safetyPassed } }, lease)
        if (settled.ok && !lease.aborted) setAttempt(value => value + 1)
        return settled.ok
      },
    }
  }, [port, selectedResidentId, signal])
  if (selected?.residentId !== undefined) {
    const key = memberKey(selected)
    const residentId = selected.residentId
    return renderSlot('resident.profile.directory', {
      residentId,
      lifecycle: selected.state,
      loadActivation,
      extraActions: renderSlot('org.templates.directory', { initialResidentId: residentId }),
      goBack: () => { setSelection(undefined) },
      circleName: selected.circles.map(circle => circle.name).join(' · ') || undefined,
      openSession: openSession === undefined ? undefined : (id: string) => { openSession(id, key) },
      openDraft: openDraft === undefined ? undefined : (prompt: string, presetId: string) => {
        openDraft(prompt, presetId, key, residentId)
      },
      showInOrganization: showInOrganization === undefined || selected.circles.length === 0
        ? undefined : () => { showInOrganization(residentId) },
      openOffboarding: openOffboarding === undefined || !OFFBOARDABLE.includes(selected.state) ? undefined : (name: string) => {
        openOffboarding(residentId, name, key)
      },
    }, {
      fallback: <div className={css.empty}>
        <p>{t('directory.profileUnavailable')}</p>
        <Button size="sm" variant="outline" onClick={() => { setSelection(undefined) }}>{t('page.close')}</Button>
      </div>,
    })
  }
  const people = rows.filter(row => row.kind === 'human')
  const residents = rows.filter(row => row.kind === 'resident')
  const counts = { all: rows.length, human: people.length, resident: residents.length }
  const withSpend = residents.filter(row => row.dailySpendUsd !== undefined)
  const dailySpend = withSpend.reduce((sum, row) => sum + (row.dailySpendUsd ?? 0), 0)
  const dailyBudget = withSpend.reduce((sum, row) => sum + (row.dailyBudgetUsd ?? 0), 0)
  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
  return <article className={css.pageContainer} aria-label={t('nav.residents')}>
    <PageFrame title={t('nav.residents')} width="full"
      subtitle={load.rows === undefined ? undefined : t('directory.counts', { people: people.length, agents: residents.length })}
      actions={<>
        {renderSlot('org.templates.directory', {})}
        {openHiring !== undefined && <Button variant="ghost" onClick={openHiring}>{t('requisition.new')}</Button>}
        {openMembers !== undefined && <Button variant="accent" icon={<IconPlusOutlineRegular size={14} />} onClick={openMembers}>{t('directory.invite')}</Button>}
      </>}
    >
      {load.failure !== undefined && <div className={css.notice}>
        <p role="alert">{t(load.failure)}</p>
        <Button size="sm" variant="outline" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
      </div>}
      {load.rows === undefined && load.failure === undefined && <div className={css.loading} role="status" aria-label={t('page.loading')}>
        <div className={css.skeleton} aria-hidden="true"><span /><span /><span /></div>
      </div>}
      {load.rows !== undefined && <div className={css.panel}>
        <dl className={css.kpis}>
          <div><dt>{t('directory.everyone')}</dt><dd>{rows.length}</dd>
            {rows.length > 0 && <AvatarStack people={rows.map(row => ({ name: row.name, kind: row.kind === 'resident' ? 'agent' : 'human' }))} />}
          </div>
          <div><dt>{t('directory.kind.human')}</dt><dd>{people.length}</dd></div>
          <div><dt>{t('directory.kind.resident')}</dt><dd>{residents.length}</dd></div>
          <div><dt>{t('directory.spend')}</dt><dd>{withSpend.length === 0 ? '—' : currency.format(dailySpend)}</dd>
            {dailyBudget > 0 && <>
              <span className={css.rowSub}>{t('directory.spendOf', { budget: currency.format(dailyBudget) })}</span>
              <progress className={css.spendProgress} max={dailyBudget} value={Math.min(dailyBudget, dailySpend)} aria-label={t('directory.spend')} />
            </>}
          </div>
        </dl>
        <div className={css.directoryFilters}>
          <Input type="search" aria-label={t('directory.search')} placeholder={t('directory.search')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
          <div className={css.directoryKinds}>
            {(['all', 'human', 'resident'] as const).map(value => <Pill key={value} active={value === kind} aria-pressed={value === kind}
              onClick={() => { setKind(value) }}>{t(`directory.kind.${value}`)} <span className={css.filterCount}>{counts[value]}</span></Pill>)}
          </div>
          <div className={css.directoryFilterTail}>
            <SegmentedControl<Layout> id="org-directory-layout" value={layout} label={t('directory.view')} onChange={setLayout}
              options={[{ value: 'cards', label: t('directory.cards') }, { value: 'table', label: t('directory.table') }]} />
            <div className={css.directorySelects}>
              <span className={css.directorySelect}>
                <select className={css.select} aria-label={t('field.circle')} value={circleId} onChange={(event) => { setCircleId(event.target.value) }}>
                  <option value="">{t('directory.allCircles')}</option>
                  {circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
                </select>
                <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </span>
              <span className={css.directorySelect}>
                <select className={css.select} aria-label={t('directory.status')} value={status} onChange={(event) => { setStatus(event.target.value) }}>
                  <option value="">{t('directory.allStates')}</option>
                  {states.map(state => <option key={state} value={state}>{t(`state.${state}`)}</option>)}
                </select>
                <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </span>
            </div>
          </div>
        </div>
        {filtered.length === 0 ? <EmptyState illustration={rows.length === 0 ? 'people' : 'search-none'}
          title={t(rows.length === 0 ? 'directory.empty' : 'directory.none')}
          primary={rows.length === 0
            ? openMembers === undefined ? undefined : <Button variant="primary" onClick={openMembers}>{t('directory.invite')}</Button>
            : <Button variant="outline" onClick={() => {
              setKind('all'); setQuery(''); setCircleId(''); setStatus('')
            }}>{t('directory.clear')}</Button>} /> : layout === 'cards'
          ? <ul className={css.directoryGrid}>{filtered.map(row => <li key={memberKey(row)}>
            <button type="button" className={css.directoryCard} onClick={() => { setSelection(memberKey(row)) }}>
              <span className={css.personTop}>
                <Avatar kind={row.kind === 'resident' ? 'agent' : 'human'} name={row.name} size={56}
                  {...(row.heartbeat === undefined ? {} : { status: row.heartbeat === 'running' ? 'online' as const : 'offline' as const })} />
                {row.kind === 'resident' ? <MemberStatus t={t} row={row} /> : <Tag>{displayRole(t, row)}</Tag>}
              </span>
              <span className={css.rowTitle}>{row.name}{row.kind === 'resident' && <Tag>{t('directory.kind.resident')}</Tag>}</span>
              {row.kind === 'resident' && <span className={css.rowSub}>{row.role}</span>}
              <span className={css.inline}>
                {row.circles.length === 0 ? <span className={css.rowSub}>—</span>
                  : row.circles.map(circle => <Tag key={circle.id} tone="info">{circle.name}</Tag>)}
              </span>
              <Capabilities t={t} row={row} />
              {row.lastActivityAt !== undefined && <span className={css.rowSub}>{t('directory.lastActive', { time: formatDate(row.lastActivityAt) })}</span>}
              {row.dailySpendUsd !== undefined && <span className={css.personCost}>
                <span>{currency.format(row.dailySpendUsd)}</span>
                {row.dailyBudgetUsd !== undefined && row.dailyBudgetUsd > 0 && <progress className={css.spendProgress}
                  max={row.dailyBudgetUsd} value={Math.min(row.dailyBudgetUsd, row.dailySpendUsd)} aria-label={t('directory.spend')} />}
              </span>}
            </button>
          </li>)}</ul>
          : <div className={css.directoryScroll}><table className={css.directoryTable} aria-label={t('nav.residents')}>
            <thead><tr>
              <th scope="col">{t('directory.name')}</th><th scope="col">{t('field.circle')}</th>
              <th scope="col">{t('directory.status')}</th>
              <th scope="col">{t('directory.activity')}</th><th scope="col">{t('directory.spend')}</th>
            </tr></thead>
            <tbody>{filtered.map(row => <tr key={memberKey(row)}>
              <th scope="row"><Button size="sm" variant="ghost" onClick={() => { setSelection(memberKey(row)) }}>{row.name}</Button></th>
              <td>{row.circles.map(circle => circle.name).join(' · ') || t('value.none')}</td>
              <td><MemberStatus t={t} row={row} /></td>
              <td>{row.lastActivityAt === undefined ? '—' : formatDate(row.lastActivityAt)}</td>
              <td>{row.dailySpendUsd === undefined ? '—' : currency.format(row.dailySpendUsd)}</td>
            </tr>)}</tbody>
          </table></div>}
      </div>}
    </PageFrame>
    {selected !== undefined && <Sheet open title={selected.name} closeLabel={t('page.close')} onClose={() => { setSelection(undefined) }}>
      <div className={css.memberPeek}>
        <Avatar kind="human" size={72} name={selected.name} />
        <strong className={css.rowTitle}>{selected.name}</strong>
      </div>
      <MemberAccessDetails member={selected} spaceRole={displayRole(t, selected)} t={t} openRole={openRole} />
      {openMembers !== undefined && <Button variant="outline" onClick={openMembers}>{t('directory.manage')}</Button>}
    </Sheet>}
  </article>
}

function memberKey(row: WorkforceMemberView): string {
  return `${row.kind}:${row.id}`
}

function displayRole(t: WorkforceTranslate, row: WorkforceMemberView): string {
  if (row.kind === 'resident') return row.role
  switch (row.role) {
    case 'owner': return t('directory.owner')
    case 'member': return t('directory.member')
    case 'admin': return t('directory.admin')
    case 'guest': return t('directory.guest')
    case 'viewer': return t('directory.viewer')
    default: return row.role
  }
}

function MemberStatus({ t, row }: { readonly t: WorkforceTranslate; readonly row: WorkforceMemberView }): ReactNode {
  return <Tag tone={STATE_TONE[row.state]}>{t(`state.${row.state}`)}</Tag>
}

function Capabilities({ t, row }: { readonly t: WorkforceTranslate; readonly row: WorkforceMemberView }): ReactNode {
  const info = row.capabilities
  if (info === undefined) return null
  return <span className={css.rowSub}>
    <span>{info.model}</span><span>{t('directory.capabilityCounts', info)}</span>
  </span>
}
