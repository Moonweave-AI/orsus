/** The page of one app: coloured prompt hero, what it can do, who may use it, recent activity with figures, and settings. */

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, CircleAlert, CircleCheck, Clock, MessageSquare, Plus } from 'lucide-react'
import {
  AppMark, Button, ConfirmDialog, Dialog, EmptyState, Input, SkeletonRows, Spark, StatCard, StatRow, Switch, conceptIcons,
  kit, localDayOf, relativeTime, writeClipboard,
} from '@moonweaveai/orsus-client-ui-primitives'
import { LiveViews, tintOf } from '../app-views/index.ts'
import { safeResultUrl, safeWebUrl } from '../app-views/fields.ts'
import type { AppView, TriggerView, WebhookView } from '@moonweaveai/orsus-experimental-integrations'
import type {
  CatalogueEntry, ConnectionView, OperationEffect, OperationRule, ReceiptView,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { CustomizeT } from '../locales.ts'
import { failureText } from './failure.ts'
import { ScopeRow } from './ScopeRow.tsx'
import { local } from './model.ts'
import { MoreMenu, Status, useViewOnly, type MoreItems } from './parts.tsx'
import type { AppsCommands, AppsFailure } from './source.ts'
import type { DirectoryKey } from './locales.ts'
import css from './directory.module.css'

const DAY_MS = 86_400_000
const EFFECTS: readonly OperationEffect[] = ['read', 'write', 'send', 'delete']
const RULES: readonly OperationRule[] = ['allow', 'ask', 'block']

/** Props of {@link AppPage}. */
export interface AppPageProps {
  readonly t: CustomizeT
  readonly app: AppView
  readonly mark?: string | undefined
  /** Catalogue entry of the product, for licence and project address. */
  readonly entry?: CatalogueEntry | undefined
  /** Connections of this app the member may use. */
  readonly connections: readonly ConnectionView[]
  readonly freeOnly: boolean
  readonly commands: AppsCommands
  /** Open a new session with the text in the message box. */
  readonly onTry: (text: string) => void
  /** Open the automation editor with this trigger of a connection. */
  readonly onAutomate: (connection: string, trigger: string) => void
  /** Open the connect dialog, for an existing connection to sign in again. */
  readonly onConnect: (existing?: ConnectionView) => void
}

const ago = (t: CustomizeT, at: number): string => {
  const { unit, n } = relativeTime(at, Date.now())
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

/** Cost and licence as one sentence each. */
const costKey = (cost: AppView['cost']): DirectoryKey => `cost.long.${cost}`

/**
 * Render the page of one app.
 * @param props - app data, commands, and navigation.
 * @returns the page body.
 */
export function AppPage(props: AppPageProps): ReactNode {
  const { t, app, mark, entry, connections, freeOnly, commands, onTry, onConnect } = props
  const zh = t('locale.code') === 'zh'
  const viewOnly = useViewOnly()
  const [selected, setSelected] = useState<string | undefined>(connections[0]?.id)
  const current = connections.find(item => item.id === selected) ?? connections[0]
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [allowing, setAllowing] = useState<{ readonly operation: string; readonly title: string } | null>(null)
  const [removing, setRemoving] = useState<ConnectionView | null>(null)
  const [renaming, setRenaming] = useState<ConnectionView | null>(null)
  const paid = app.cost === 'metered' && freeOnly
  const first = app.examples[0]
  const look = app.presentation
  const accent = tintOf(look?.accent)['--app-accent']

  const run = async (work: Promise<{ readonly ok: boolean } | AppsFailure>): Promise<boolean> => {
    setFailure(null)
    const answer = await work
    if (!answer.ok) setFailure(answer as AppsFailure)
    return answer.ok
  }
  const setRule = (operation: string, rule: OperationRule): void => {
    if (current === undefined) return
    void run(commands.update(current.id, { rules: { [operation]: rule } }))
  }

  const accountMenu = (connection: ConnectionView): MoreItems => [
    { id: 'rename', label: t('account.rename'), onSelect: () => { setRenaming(connection) } },
    { id: 'check', label: t('account.check'), onSelect: () => { void run(commands.check(connection.id)) } },
    { id: 'signin', label: t('dir.signInAgain'), onSelect: () => { onConnect(connection) } },
    ...app.polls ? [{
      id: 'watch', label: t('account.watch'), checked: connection.watching,
      onSelect: () => { void run(commands.update(connection.id, { watch: !connection.watching })) },
    }] : [],
    { id: 'disconnect', label: t('disconnect'), danger: true, onSelect: () => { setRemoving(connection) } },
  ]

  const problemLine = (connection: ConnectionView): string => {
    if (connection.status === 'signed-out' || connection.problem !== undefined) {
      return connection.problem === undefined
        ? t('fail.signed-out')
        : failureText(t, { reason: connection.problem, message: '' })
    }
    if (connection.status === 'unreachable') return t('fail.unreachable')
    const account = connection.account === '' ? t('account.signedIn') : t('account.signedInAs', { account: connection.account })
    return connection.checkedAt === undefined ? account : `${account} · ${t('account.checked', { when: ago(t, connection.checkedAt) })}`
  }

  const accountPickerMenu = (withStatus: boolean): ReactNode => (
    current === undefined ? null : (
      <kit.Menu
        align="end"
        items={connections.map(item => ({
          id: item.id, label: item.label, checked: item.id === current.id, role: 'menuitemradio', onSelect: () => { setSelected(item.id) },
        }))}
        trigger={trigger => (
          withStatus ? (
            <Button {...trigger} size="sm" variant="secondary" aria-label={t('app.forAccount', { name: current.label })}>
              <Status tone={current.status === 'ready' ? 'ok' : 'warn'} />{current.label}<ChevronDown size={14} aria-hidden="true" />
            </Button>
          ) : (
            <Button {...trigger} size="sm" variant="ghost">
              {t('app.forAccount', { name: current.label })}<ChevronDown size={14} aria-hidden="true" />
            </Button>
          )
        )}
      />
    )
  )

  const hasCapabilities = app.operations.length > 0 || app.triggers.length > 0 || (current !== undefined && look?.scope !== undefined)

  return (
    <div className={css.app} style={{ '--app': accent } as CSSProperties}>
      <div className={css.appHead}>
        <AppMark name={app.name} mark={mark} size={56} className={css.appHeadMark} />
        <div className={css.appHeadText}>
          <h1 className={css.title}>{app.name}</h1>
          <div className={css.meta}>
            {local(app.summary, zh)} · {t(`cost.${app.cost}`)}{entry === undefined ? '' : `, ${entry.license}`}
          </div>
        </div>
        <div className={css.actions}>
          <Button
            variant={connections.length === 0 ? 'primary' : 'secondary'}
            icon={<Plus size={14} />}
            disabled={viewOnly !== undefined || paid}
            title={viewOnly}
            onClick={() => { onConnect() }}
          >
            {connections.length === 0 ? t('connect') : t('dir.addAccount')}
          </Button>
          {connections.length > 0 && first !== undefined && (
            <Button variant="primary" icon={<MessageSquare size={14} />} onClick={() => { onTry(local(first, zh)) }}>
              {t('app.try')}
            </Button>
          )}
        </div>
      </div>
      {viewOnly !== undefined && <div className={css.notice} role="status">{viewOnly}</div>}
      {paid && <div className={css.notice} role="status">{t('app.paidRefused')}</div>}
      {failure !== null && <div className={css.notice} data-tone="danger" role="alert">{failureText(t, failure)}</div>}
      {app.examples.length > 0 && (
        <div className={css.hero} role="group" aria-label={t('app.examples')}>
          {app.examples.slice(0, 3).map((example) => {
            const text = local(example, zh)
            return (
              <button key={example.en} type="button" className={css.prompt} onClick={() => { onTry(text) }}>
                <AppMark name={app.name} mark={mark} size={20} />
                <span>{text}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      )}

      {look !== undefined && (
        <section className={css.block} aria-label={t('app.live')}>
          {current === undefined ? (
            <div className={css.upcoming}>
              <ul className={css.upcomingList}>
                {look.views.map(view => <li key={view.id}>{local(view.title, zh)}</li>)}
              </ul>
              <p className={css.meta}>{t('app.liveLater', { name: app.name })}</p>
              <Button variant="secondary" disabled={viewOnly !== undefined || paid} onClick={() => { onConnect() }}>{t('connect')}</Button>
            </div>
          ) : (
            <LiveViews key={current.id} app={app} connection={current} remote={commands.live} end={accountPickerMenu(true)} />
          )}
        </section>
      )}

      {hasCapabilities && (
        <section className={css.block} aria-label={t('app.whatItCanDo')}>
          <h2 className={css.blockTitle}>
            {t('app.whatItCanDo')}
            {current !== undefined && look === undefined && (
              <span className={css.side}>
                {connections.length > 1
                  ? accountPickerMenu(false)
                  : <span className={css.meta}>{t('app.forAccount', { name: current.label })}</span>}
              </span>
            )}
          </h2>
          {current !== undefined && look?.scope !== undefined && (
            <ScopeRow
              key={current.id}
              t={t}
              scope={look.scope}
              connection={current}
              commands={commands}
              onChange={(scope) => { void run(commands.update(current.id, { scope })) }}
            />
          )}
          {EFFECTS.map((effect) => {
            const operations = app.operations.filter(operation => operation.effect === effect)
            if (operations.length === 0) return null
            return (
              <div key={effect} role="group" aria-label={t(`effect.group.${effect}`)}>
                {operations.map((operation) => {
                  const title = local(operation.title, zh)
                  const rule = current?.rules[operation.id] ?? (effect === 'read' ? 'allow' : 'ask')
                  return (
                    <div key={operation.id} className={css.line}>
                      <div className={css.lineText}>{title}</div>
                      <span className={css.effect}>{t(`effect.${effect}`)}</span>
                      {current !== undefined && (
                        <kit.Menu
                          align="end"
                          items={RULES.map(item => ({
                            id: item,
                            label: t(`rule.${item}`),
                            checked: rule === item,
                            role: 'menuitemradio',
                            onSelect: () => {
                              if (item === 'allow' && rule !== 'allow' && (effect === 'send' || effect === 'delete')) {
                                setAllowing({ operation: operation.id, title })
                              } else if (item !== rule) setRule(operation.id, item)
                            },
                          }))}
                          trigger={trigger => (
                            <Button
                              {...trigger}
                              size="sm"
                              variant="secondary"
                              className={css.rule}
                              disabled={!current.editable}
                              aria-label={t('rule.for', { name: title, rule: t(`rule.${rule}`) })}
                            >
                              {t(`rule.${rule}`)}<ChevronDown size={14} aria-hidden="true" />
                            </Button>
                          )}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
          {app.triggers.map((trigger: TriggerView) => (
            <div key={trigger.id} className={css.line}>
              <Clock size={16} aria-hidden="true" />
              <div className={css.lineText}>
                {local(trigger.title, zh)}
                {trigger.deliveryOnly && <div className={css.meta}>{t('app.deliveryOnly')}</div>}
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus size={14} />}
                disabled={current === undefined || viewOnly !== undefined}
                title={current === undefined ? t('app.connectFirst') : viewOnly}
                aria-label={t('app.createAutomationFor', { name: local(trigger.title, zh) })}
                onClick={() => { if (current !== undefined) props.onAutomate(current.id, trigger.id) }}
              >
                {t('app.createAutomation')}
              </Button>
            </div>
          ))}
        </section>
      )}

      <section className={css.block} aria-label={t('app.whoMayUse')}>
        <h2 className={css.blockTitle}>{t('app.whoMayUse')}</h2>
        {connections.length === 0 && (
          <p className={css.empty}>
            <span>{t('app.noAccountAccess')}</span>
            <Button size="sm" variant="secondary" disabled={viewOnly !== undefined || paid} onClick={() => { onConnect() }}>
              {t('connect')}
            </Button>
          </p>
        )}
        {connections.map(connection => (
          <div key={connection.id} className={css.line} role="group" aria-label={connection.label}>
            <Status tone={connection.status === 'ready' ? 'ok' : 'warn'} />
            <div className={css.lineText}>
              <div className={css.lineName}>{connection.label}</div>
              <div className={css.meta}>{problemLine(connection)}</div>
            </div>
            {connection.status === 'signed-out' && connection.editable && (
              <Button size="sm" variant="secondary" onClick={() => { onConnect(connection) }}>{t('dir.signInAgain')}</Button>
            )}
            <kit.Menu
              align="end"
              items={(['member', 'space'] as const).map(access => ({
                id: access,
                label: t(`access.${access}`),
                checked: connection.access === access,
                role: 'menuitemradio',
                onSelect: () => { void run(commands.update(connection.id, { access })) },
              }))}
              trigger={trigger => (
                <Button
                  {...trigger}
                  size="sm"
                  variant="secondary"
                  disabled={!connection.editable}
                  aria-label={t('account.accessFor', { name: connection.label, access: t(`access.${connection.access}`) })}
                >
                  {t(`access.${connection.access}`)}<ChevronDown size={14} aria-hidden="true" />
                </Button>
              )}
            />
            {connection.editable && <MoreMenu label={t('dir.moreFor', { name: connection.label })} items={accountMenu(connection)} />}
          </div>
        ))}
      </section>

      <section className={css.block} aria-label={t('app.recent')}>
        <h2 className={css.blockTitle}>{t('app.recent')}</h2>
        {current === undefined ? (
          <p className={css.empty}>
            <span>{t('app.recentConnect')}</span>
            <Button size="sm" variant="secondary" disabled={viewOnly !== undefined || paid} onClick={() => { onConnect() }}>
              {t('connect')}
            </Button>
          </p>
        ) : (
          <Receipts
            key={current.id}
            t={t}
            app={app}
            connection={current}
            commands={commands}
            onTry={first === undefined ? undefined : () => { onTry(local(first, zh)) }}
          />
        )}
      </section>

      <section className={css.block} aria-label={t('app.settings')}>
        <h2 className={css.blockTitle}>{t('app.settings')}</h2>
        {current !== undefined && current.editable && app.polls && (
          <div className={css.line}>
            <div className={css.lineText}>
              <div className={css.lineName}>{t('account.watch')}</div>
              <div className={css.meta}>{t('app.watchDesc')}</div>
            </div>
            <Switch
              label={t('account.watch')}
              checked={current.watching}
              disabled={viewOnly !== undefined}
              onChange={(watch) => { void run(commands.update(current.id, { watch })) }}
            />
          </div>
        )}
        {app.webhook !== undefined && current !== undefined && current.editable && (
          <Deliveries key={current.id} t={t} setup={local(app.webhook, zh)} connection={current} commands={commands} />
        )}
        <dl className={css.kv}>
          <dt>{t('info.cost')}</dt><dd>{t(costKey(app.cost))}</dd>
          {entry !== undefined && <><dt>{t('info.licence')}</dt><dd>{entry.license}</dd></>}
          <dt>{t('info.data')}</dt>
          <dd>{app.server.kind === 'fixed' ? t('info.data.fixed', { url: app.server.url ?? app.name }) : t('info.data.own')}</dd>
          <dt>{t('info.tested')}</dt><dd>{app.tested}</dd>
          {(() => {
            const upstreamUrl = entry === undefined ? undefined : safeWebUrl(entry.upstream)
            return upstreamUrl === undefined ? null : (
              <>
                <dt>{t('info.source')}</dt>
                <dd>
                  <a className={css.link} href={upstreamUrl} target="_blank" rel="noopener noreferrer">
                    {upstreamUrl.replace(/^https?:\/\//, '')}
                  </a>
                </dd>
              </>
            )
          })()}
        </dl>
      </section>

      {allowing !== null && current !== undefined && (
        <ConfirmDialog
          soft
          title={t('allow.title', { name: allowing.title })}
          confirmLabel={t('allow.confirm')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setAllowing(null) }}
          onConfirm={() => { const { operation } = allowing; setAllowing(null); setRule(operation, 'allow') }}
        >
          {t('allow.body', { name: allowing.title, account: current.label, app: app.name })}
        </ConfirmDialog>
      )}
      {removing !== null && (
        <ConfirmDialog
          soft
          title={t('disconnect.title', { name: removing.label })}
          confirmLabel={t('disconnect')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setRemoving(null) }}
          onConfirm={() => { const { id } = removing; setRemoving(null); void run(commands.disconnect(id)) }}
        >
          {t('disconnect.body', { account: removing.account === '' ? removing.label : removing.account, app: app.name })}
        </ConfirmDialog>
      )}
      {renaming !== null && (
        <Rename
          t={t}
          connection={renaming}
          onClose={() => { setRenaming(null) }}
          onSave={(label) => { const { id } = renaming; setRenaming(null); void run(commands.update(id, { label })) }}
        />
      )}
    </div>
  )
}

function Rename({ t, connection, onClose, onSave }: {
  readonly t: CustomizeT
  readonly connection: ConnectionView
  readonly onClose: () => void
  readonly onSave: (label: string) => void
}): ReactNode {
  const [label, setLabel] = useState(connection.label)
  const save = (): void => { if (label.trim() !== '') onSave(label.trim()) }
  return (
    <Dialog
      soft
      title={t('account.rename')}
      size="sm"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={save}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={label.trim() === ''} onClick={save}>{t('save')}</Button>
        </>
      )}
    >
      <Input aria-label={t('name')} value={label} onChange={(event) => { setLabel(event.target.value) }} />
    </Dialog>
  )
}

/** Address for the server's own notifications; a secret is shown only by the call that created it. */
function Deliveries({ t, setup, connection, commands }: {
  readonly t: CustomizeT
  readonly setup: string
  readonly connection: ConnectionView
  readonly commands: AppsCommands
}): ReactNode {
  const [view, setView] = useState<WebhookView | null>(null)
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const secret = view?.secret
  const ask = (renew: boolean): void => {
    setBusy(true)
    setFailure(null)
    setCopied(false)
    void commands.webhook(connection.id, renew).then((answer) => {
      setBusy(false)
      if (answer.ok) setView(answer.value)
      else setFailure(answer)
    })
  }
  return (
    <>
      <div className={css.line}>
        <div className={css.lineText}>
          <div className={css.lineName}>{t('app.deliveries')}</div>
          <div className={css.meta}>{setup}</div>
          {view === null ? null : (
            <>
              <div>{t('delivery.address')} <span className={css.code}>{view.url}</span></div>
              {view.secret !== undefined && <div>{t('delivery.secret')} <span className={css.code}>{view.secret}</span></div>}
              {view.secret !== undefined && <div className={css.meta}>{t('delivery.once')}</div>}
            </>
          )}
        </div>
        {secret !== undefined && (
          <Button size="sm" variant="secondary" onClick={() => { void writeClipboard(secret).then(setCopied) }}>
            {copied ? t('delivery.copied') : t('delivery.copy')}
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => { ask(view !== null) }}>
          {view === null ? t('delivery.show') : t('delivery.renew')}
        </Button>
      </div>
      {failure !== null && <div className={css.notice} data-tone="danger" role="alert">{failureText(t, failure)}</div>}
    </>
  )
}

function receiptDaysOf(rows: readonly ReceiptView[]): readonly { readonly day: number; readonly count: number }[] {
  if (rows.length === 0) return []
  const byDay = new Map<number, number>()
  let minDay = Infinity
  let maxDay = -Infinity
  for (const row of rows) {
    const day = localDayOf(row.at)
    byDay.set(day, (byDay.get(day) ?? 0) + 1)
    if (day < minDay) minDay = day
    if (day > maxDay) maxDay = day
  }
  if (!Number.isFinite(minDay) || !Number.isFinite(maxDay) || maxDay <= minDay) return []
  const startDay = Math.max(minDay, maxDay - 29)
  const out: { readonly day: number; readonly count: number }[] = []
  for (let day = startDay; day <= maxDay; day++) out.push({ day, count: byDay.get(day) ?? 0 })
  return out.length >= 2 ? out : []
}

/** Calls that changed something, preceded by recorded activity figures. */
function Receipts({ t, app, connection, commands, onTry }: {
  readonly t: CustomizeT
  readonly app: AppView
  readonly connection: ConnectionView
  readonly commands: AppsCommands
  readonly onTry?: (() => void) | undefined
}): ReactNode {
  const zh = t('locale.code') === 'zh'
  const lang = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(lang)
  // A day number names a calendar date, so it is formatted in UTC.
  const dayFmt = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const [rows, setRows] = useState<readonly ReceiptView[] | null>(null)
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let live = true
    void commands.receipts(connection.id).then((answer) => {
      if (!live) return
      if (answer.ok) { setRows(answer.value); setFailure(null) }
      else setFailure(answer)
    })
    return () => { live = false }
  }, [commands, connection.id, turn])

  const daily = useMemo(() => receiptDaysOf(rows ?? []), [rows])
  const titleOf = (receipt: ReceiptView): string => {
    const operation = app.operations.find(item => item.id === receipt.operation)
    return operation === undefined ? receipt.operation : local(operation.title, zh)
  }

  if (failure !== null) {
    return (
      <p className={css.empty} role="alert">
        <span>{failureText(t, failure)}</span>
        <Button size="sm" variant="secondary" onClick={() => { setTurn(value => value + 1) }}>{t('retry')}</Button>
      </p>
    )
  }
  if (rows === null) return <SkeletonRows rows={2} label={t('loading')} />
  if (rows.length === 0) {
    return (
      <p className={css.empty}>
        <span>{t('app.noUse')}</span>
        {onTry !== undefined && <Button size="sm" variant="secondary" onClick={onTry}>{t('app.try')}</Button>}
      </p>
    )
  }

  const finished = rows.filter(row => row.status !== 'running')
  const doneCount = finished.filter(row => row.status === 'done').length
  const failedCount = finished.filter(row => row.status === 'failed').length
  const unknownCount = finished.filter(row => row.status === 'unknown').length
  const newest = rows.reduce<ReceiptView | undefined>(
    (best, row) => best === undefined || row.at > best.at ? row : best,
    undefined,
  )
  const firstDay = daily[0]
  const lastDay = daily.at(-1)

  return (
    <>
      <StatRow className={css.activityFigures} label={t('app.recent')}>
        <StatCard
          icon={<conceptIcons.run size={16} />}
          label={t('app.fig.changes')}
          parts={[{ value: amount.format(rows.length), unit: t('app.fig.callsUnit') }]}
          note={connection.label}
          picture="beside"
        >
          {firstDay !== undefined && lastDay !== undefined
            ? (
              <Spark
                label={t('app.fig.byDay')}
                from={dayFmt.format(firstDay.day * DAY_MS)}
                to={dayFmt.format(lastDay.day * DAY_MS)}
                points={daily.map(point => ({
                  value: point.count,
                  text: t('app.fig.dayCount', { date: dayFmt.format(point.day * DAY_MS), n: amount.format(point.count) }),
                }))}
              />
            )
            : undefined}
        </StatCard>
        {finished.length > 0 && (
          <StatCard
            icon={<conceptIcons.task size={16} />}
            label={t('app.fig.succeeded')}
            parts={[{ value: amount.format(doneCount), unit: t('app.fig.ofTotal', { n: amount.format(finished.length) }) }]}
            note={
              failedCount > 0
                ? t('app.fig.failedCount', { n: amount.format(failedCount) })
                : unknownCount > 0
                  ? t('app.fig.unknownCount', { n: amount.format(unknownCount) })
                  : t('app.fig.allSucceeded')
            }
          />
        )}
        {newest !== undefined && (
          <StatCard
            icon={<conceptIcons.time size={16} />}
            label={t('app.fig.latest')}
            parts={[{ value: ago(t, newest.at) }]}
            note={titleOf(newest)}
          />
        )}
      </StatRow>
      {rows.map((receipt) => {
        const receiptUrl = safeResultUrl(receipt.url, connection.baseUrl)
        return (
          <div key={receipt.id} className={css.line}>
            {receipt.status === 'done'
              ? <CircleCheck size={16} aria-hidden="true" />
              : receipt.status === 'running'
                ? <Clock size={16} aria-hidden="true" />
                : <CircleAlert size={16} aria-hidden="true" />}
            <div className={css.lineText}>
              {titleOf(receipt)}
              {receipt.status !== 'done' && <span> · {t(`receipt.${receipt.status}`)}</span>}
              <div className={css.meta}>
                {t(`receipt.by.${receipt.by.kind}`, { id: receipt.by.id })}
                {receipt.approvedBy === undefined ? '' : ` · ${t('receipt.approvedBy', { id: receipt.approvedBy })}`}
              </div>
              <div className={css.meta}>{receipt.preview}</div>
              {receipt.status === 'unknown' && <div className={css.meta}>{t('receipt.unknownHelp', { app: app.name })}</div>}
            </div>
            {receiptUrl !== undefined && (
              <a className={css.link} href={receiptUrl} target="_blank" rel="noopener noreferrer">{t('dir.open')}</a>
            )}
            <span className={css.meta}>{ago(t, receipt.at)}</span>
          </div>
        )
      })}
    </>
  )
}

/**
 * What the page shows when the address names an app that is not installed here.
 * @param props - translator and the way back.
 * @returns the empty state.
 */
export function AppMissing({ t, onBack }: { readonly t: CustomizeT; readonly onBack: () => void }): ReactNode {
  return (
    <EmptyState
      illustration="missing"
      title={t('app.missing')}
      body={t('app.missingBody')}
      action={<Button variant="primary" onClick={onBack}>{t('backToCustomize')}</Button>}
    />
  )
}
