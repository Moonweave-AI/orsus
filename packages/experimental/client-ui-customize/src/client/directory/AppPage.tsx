/**
 * ONE unified detail page for every app, however it connects (native account, token, OAuth, bot, local REST bridge, or
 * remote/local MCP server): identical header, prompt examples, live views, what it can do & tools, events, connected
 * accounts with real last-use timestamps, who may use it (real Space agents, never raw IDs), recent activity, and settings.
 */

import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, CircleAlert, CircleCheck, Clock, MessageSquare, Plus } from 'lucide-react'
import {
  ErrorBar, Button, ConfirmDialog, Dialog, EmptyState, IconRefreshOutlineRegular,
  Input, SkeletonRows, Spark, StatCard, StatRow, Switch, Tag, Toast, conceptIcons, kit, localDayOf, relativeTime, writeClipboard,
  formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import { LiveViews, tintOf } from '../app-views/index.ts'
import { safeResultUrl, safeWebUrl } from '../app-views/fields.ts'
import type { AppView, TriggerView, WebhookView } from '@moonweaveai/orsus-experimental-integrations'
import type {
  AppCost, CatalogueEntry, ConnectionView, OperationEffect, OperationRule, ReceiptView,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { AgentRef, Outcome } from '../controller.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import type { McpConnectorTemplate } from '../mcp-templates.ts'
import type { PluginEntity, PluginToolEntry } from '../types.ts'
import { HookSecret } from '../automations/HookSecret.tsx'
import type { McpAppCommands } from './ConnectDialog.tsx'
import { desktopChatRequest } from './desktop-chat.ts'
import { LiveSyncGuide } from './LiveSyncGuide.tsx'
import { failureText, plainErrorSentence } from './failure.ts'
import { ScopeRow } from './ScopeRow.tsx'
import { isConnectionSignedOut, isConnectionUnreachable, isConnectionVerified, local } from './model.ts'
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
  /** Native app definition when registered. */
  readonly app?: AppView | undefined
  /** Curated MCP template when available for this product. */
  readonly mcpTemplate?: McpConnectorTemplate | undefined
  /** Configured MCP server entities belonging to this product. */
  readonly mcpConnectors?: readonly PluginEntity[] | undefined
  /** Display name fallback when viewing a custom MCP-only server. */
  readonly fallbackName?: string | undefined
  /** Summary fallback when viewing an MCP-only server. */
  readonly fallbackSummary?: string | undefined
  readonly mark?: string | undefined
  /** Catalogue entry of the product, for licence and project address. */
  readonly entry?: CatalogueEntry | undefined
  /** Connections of this app the member may use. */
  readonly connections: readonly ConnectionView[]
  /** All connections in the directory so restricting one app preserves access to other apps. */
  readonly allConnections?: readonly ConnectionView[] | undefined
  /** Active agents in the Space, used to show real agent names and toggle per-agent access. */
  readonly agents?: readonly AgentRef[] | undefined
  /** Space members and agents for resolving receipt actor IDs to real names. */
  readonly people?: readonly { readonly id: string; readonly name: string }[] | undefined
  readonly freeOnly: boolean
  readonly commands?: AppsCommands | undefined
  readonly mcpCommands?: McpAppCommands | undefined
  /** Create or replace the webhook secret used by QQ OneBot v11 automation deliveries. */
  readonly onHookSecret?: ((renew: boolean) => Promise<Outcome>) | undefined
  /** Open a new session with the text in the message box. */
  readonly onTry: (text: string) => void
  /** Open the automation editor with this trigger of a connection. */
  readonly onAutomate: (connection: string, trigger: string) => void
  /** Open the unified connect dialog, optionally re-authenticating an existing native connection. */
  readonly onConnect: (existing?: ConnectionView, manual?: boolean) => void
}

const ago = (t: CustomizeT, at: number): string => {
  const { unit, n } = relativeTime(at, Date.now())
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

const costKey = (cost: AppCost): DirectoryKey => `cost.long.${cost}`

interface NormalizedMcpTool {
  readonly name: string
  readonly desc?: string
  readonly permKey?: CustomizeKey
}

function normalizeMcpTool(entry: PluginToolEntry): NormalizedMcpTool {
  if (typeof entry === 'string') return { name: entry }
  return {
    name: entry.name,
    ...(entry.desc !== undefined && entry.desc !== '' ? { desc: entry.desc } : {}),
    ...(entry.perm === 'read' ? { permKey: 'permRead' }
      : entry.perm === 'ask' ? { permKey: 'permAsk' }
        : entry.perm === 'write' ? { permKey: 'permWrite' } : {}),
  }
}

/**
 * Prompt actions shared by every app page.
 * @param props - localized examples, app identity and session action.
 * @returns clickable examples when available.
 */
export function AppExamples({ t, name, mark, examples, onTry }: {
  readonly t: CustomizeT
  readonly name: string
  readonly mark?: string | undefined
  readonly examples: readonly string[]
  readonly onTry: (text: string) => void
}): ReactNode {
  if (examples.length === 0) return null
  return (
    <div className={css.hero} role="group" aria-label={t('app.examples')}>
      {examples.slice(0, 3).map(text => (
        <button key={text} type="button" className={css.prompt} onClick={() => { onTry(text) }}>
          <BrandAppMark name={name} mark={mark} size={20} />
          <span>{text}</span>
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}

/**
 * Render the unified page of one app.
 * @param props - app and/or MCP data, commands, Space people/agents, and navigation.
 * @returns the page body.
 */
export function AppPage(props: AppPageProps): ReactNode {
  const {
    t, app, mcpTemplate, mcpConnectors = [], fallbackName, fallbackSummary, mark, entry,
    connections, allConnections, agents = [], people = [], freeOnly, commands, mcpCommands, onHookSecret, onTry, onConnect,
  } = props
  const zh = t('locale.code') === 'zh'
  const viewOnly = useViewOnly()
  const isColab = app?.id === 'colab'
  const onebotUrl = `${typeof window !== 'undefined' && window.location.origin !== '' ? window.location.origin : 'http://127.0.0.1:3080'}/api/automations/onebot`

  const productName = app?.name ?? mcpTemplate?.name ?? mcpConnectors[0]?.name ?? fallbackName ?? 'App'
  const productSummary = app !== undefined
    ? local(app.summary, zh)
    : mcpTemplate !== undefined
      ? t(mcpTemplate.descKey)
      : mcpConnectors[0]?.desc ?? fallbackSummary ?? ''
  const productCost: AppCost = app?.cost ?? (mcpTemplate?.slug === 'postgres' || mcpTemplate?.slug === 'playwright' ? 'free' : 'own-account')

  const [selected, setSelected] = useState<string | undefined>(connections[0]?.id)
  const current = connections.find(item => item.id === selected) ?? connections[0]
  const desktop = desktopChatRequest(app)
  const localChat = desktop !== undefined && current?.method === desktop.method
  const [failure, setFailure] = useState<AppsFailure | null>(null)
  const [allowing, setAllowing] = useState<{ readonly operations: readonly string[]; readonly title: string } | null>(null)
  const [removing, setRemoving] = useState<ConnectionView | null>(null)
  const [removingMcp, setRemovingMcp] = useState<PluginEntity | null>(null)
  const [renaming, setRenaming] = useState<ConnectionView | null>(null)
  const [liveSyncRevision, setLiveSyncRevision] = useState(0)

  const installedMcp = useMemo(() => mcpConnectors.filter(c => c.installed), [mcpConnectors])
  const connectedMcp = useMemo(() => installedMcp.filter(c => c.on && c.conn === 'ok'), [installedMcp])
  const attentionMcp = useMemo(() => installedMcp.filter(c => c.on && (c.conn === 'error' || c.conn === 'signin')), [installedMcp])
  const signedOutConnections = useMemo(() => connections.filter(isConnectionSignedOut), [connections])
  const unreachableConnections = useMemo(() => connections.filter(isConnectionUnreachable), [connections])
  const hasAnyAccount = connections.length > 0 || installedMcp.length > 0
  const anyConnected = connections.some(isConnectionVerified) || connectedMcp.length > 0

  const mcpTools = useMemo(() => {
    const map = new Map<string, NormalizedMcpTool>()
    for (const server of installedMcp) {
      for (const raw of server.tools ?? []) {
        const tool = normalizeMcpTool(raw)
        if (!map.has(tool.name)) map.set(tool.name, tool)
      }
    }
    return [...map.values()]
  }, [installedMcp])

  const exampleTexts = useMemo(() => {
    if (app !== undefined && app.examples.length > 0) {
      return app.examples.map(item => local(item, zh))
    }
    if (mcpTemplate !== undefined) {
      return [t(mcpTemplate.promptKeys[0]), t(mcpTemplate.promptKeys[1]), t(mcpTemplate.promptKeys[2])]
    }
    return [
      t('prompt.connector.1', { name: productName }),
      t('prompt.connector.2', { name: productName }),
      t('prompt.connector.3', { name: productName }),
    ]
  }, [app, mcpTemplate, productName, t, zh])

  const nameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const person of people) map.set(person.id, person.name)
    for (const agent of agents) map.set(agent.id, agent.name)
    return map
  }, [agents, people])

  const paid = productCost === 'metered' && freeOnly
  const firstExample = exampleTexts[0]
  const look = app?.presentation
  const accent = tintOf(look?.accent)['--app-accent']

  const run = async (work: Promise<{ readonly ok: boolean } | AppsFailure> | undefined): Promise<boolean> => {
    if (work === undefined) return false
    setFailure(null)
    const answer = await work
    if (!answer.ok) setFailure(answer as AppsFailure)
    return answer.ok
  }
  const setRules = (rules: Readonly<Record<string, OperationRule>>): void => {
    if (current === undefined || commands === undefined) return
    void run(commands.update(current.id, { rules }))
  }
  const setRule = (operation: string, rule: OperationRule): void => {
    setRules({ [operation]: rule })
  }

  const toggleNativeAgent = async (agentId: string, enableForApp: boolean): Promise<void> => {
    if (commands?.select === undefined || connections.length === 0) return
    const appConnIds = new Set<string>(connections.map(c => c.id))
    const universe = allConnections ?? connections
    const existingSel = commands.selection === undefined ? null : await commands.selection({ kind: 'agent', id: agentId })
    if (existingSel !== null && !existingSel.ok) {
      setFailure(existingSel)
      return
    }
    const currentSelection = existingSel !== null ? existingSel.value : null
    if (currentSelection === null) {
      if (enableForApp) return
      const kept = universe.filter(c => !appConnIds.has(c.id)).map(c => c.id)
      await run(commands.select({ kind: 'agent', id: agentId }, kept))
      return
    }
    if (enableForApp) {
      const merged = [...new Set([...currentSelection, ...connections.map(c => c.id)])]
      const mergedSet = new Set<string>(merged)
      const includesAll = universe.length > 0 && universe.every(c => mergedSet.has(c.id))
      await run(commands.select({ kind: 'agent', id: agentId }, includesAll ? null : merged))
      return
    }
    const next = currentSelection.filter(id => !appConnIds.has(id))
    await run(commands.select({ kind: 'agent', id: agentId }, next))
  }

  const toggleMcpAgent = async (agentId: string, enableForApp: boolean): Promise<void> => {
    if (mcpCommands === undefined || installedMcp.length === 0) return
    const level = enableForApp ? 'write' : 'off'
    await Promise.all(installedMcp.map(server => mcpCommands.setAccess(agentId, server.id, level)))
  }

  const accountMenu = (connection: ConnectionView): MoreItems => [
    { id: 'rename', label: t('account.rename'), onSelect: () => { setRenaming(connection) } },
    ...(commands === undefined ? [] : [
      { id: 'check', label: t('account.check'), onSelect: () => { void run(commands.check(connection.id)) } },
    ]),
    { id: 'signin', label: t('dir.signInAgain'), onSelect: () => { onConnect(connection) } },
    ...(app?.polls && commands !== undefined ? [{
      id: 'watch', label: t('account.watch'), checked: connection.watching,
      onSelect: () => { void run(commands.update(connection.id, { watch: !connection.watching })) },
    }] : []),
    { id: 'disconnect', label: t('disconnect'), danger: true, onSelect: () => { setRemoving(connection) } },
  ]

  const problemLine = (connection: ConnectionView): string => {
    if (isConnectionSignedOut(connection)) {
      return connection.problem === undefined
        ? t('fail.signed-out')
        : failureText(t, { reason: connection.problem, message: '' })
    }
    if (isConnectionUnreachable(connection)) {
      return failureText(t, { reason: connection.problem ?? 'unreachable', message: '' })
    }
    const account = connection.account === '' ? t('account.signedIn') : t('account.signedInAs', { account: connection.account })
    if (!isConnectionVerified(connection)) {
      return `${account} · ${t('connState.unverifiedHint')}`
    }
    const parts = [account]
    if (connection.lastUsedAt !== undefined) {
      parts.push(t('account.lastUsed', { when: ago(t, connection.lastUsedAt) }))
    } else if (connection.checkedAt !== undefined) {
      parts.push(t('account.checked', { when: ago(t, connection.checkedAt) }))
    }
    return parts.join(' · ')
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
              <Status tone={isConnectionVerified(current) ? 'ok' : 'warn'} />{current.label}<ChevronDown size={14} aria-hidden="true" />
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

  const nativeOps = app?.operations ?? []
  const triggers = app?.triggers ?? []
  const totalKnownTools = nativeOps.length + mcpTools.length
  const mcpToolsPending = mcpTools.length === 0 && (mcpTemplate !== undefined || mcpConnectors.length > 0) && connectedMcp.length === 0

  return (
    <div className={css.app} style={{ '--app': accent } as CSSProperties}>
      <div className={css.appHead}>
        <BrandAppMark name={productName} mark={mark} size={56} className={css.appHeadMark} />
        <div className={css.appHeadText}>
          <h1 className={css.title}>{productName}</h1>
          <div className={css.meta}>
            {productSummary === '' ? t(`cost.${productCost}`) : `${productSummary} · ${t(`cost.${productCost}`)}`}
          </div>
        </div>
        <div className={css.actions}>
          <Button
            variant={!hasAnyAccount ? 'primary' : 'secondary'}
            icon={<Plus size={14} />}
            disabled={viewOnly !== undefined || paid}
            title={viewOnly}
            onClick={() => { onConnect() }}
          >
            {!hasAnyAccount ? (isColab ? t('connect.colabAction') : t('connect')) : t('dir.addAccount')}
          </Button>
          {!hasAnyAccount && commands && desktop && (
            <Button variant="secondary" disabled={viewOnly !== undefined || paid} onClick={() => { onConnect(undefined, true) }}>
              {t('connect.otherWays')}
            </Button>
          )}
          {anyConnected && firstExample !== undefined && (
            <Button variant="primary" icon={<MessageSquare size={14} />} onClick={() => { onTry(firstExample) }}>
              {t('app.try')}
            </Button>
          )}
        </div>
      </div>

      {viewOnly !== undefined && <div className={css.notice} role="status">{viewOnly}</div>}
      {paid && <div className={css.notice} role="status">{t('app.paidRefused')}</div>}
      {failure !== null && <Toast text={failureText(t, failure)} onDone={() => { setFailure(null) }} />}
      {(() => {
        const primaryMcpError = attentionMcp.find(server => server.conn === 'error')
        const primarySignedOut = signedOutConnections[0]
        const primaryUnreachable = unreachableConnections[0]
        const primaryMcpSignin = attentionMcp.find(server => server.conn === 'signin')
        if (primaryMcpError !== undefined) {
          const plainReason = plainErrorSentence(t, primaryMcpError.connNote, 'fail.unreachable')
          return (
            <ErrorBar key={primaryMcpError.id} tone="danger">
              <span className={css.lineText}>{`${t('connState.unreachable')} — ${plainReason}`}</span>
              {mcpCommands !== undefined && (
                <Button
                  variant="secondary"
                  size="xs"
                  icon={<IconRefreshOutlineRegular size={14} />}
                  disabled={viewOnly !== undefined}
                  onClick={() => { void mcpCommands.reauth(primaryMcpError.id) }}
                >
                  {t('retry')}
                </Button>
              )}
            </ErrorBar>
          )
        }
        if (primarySignedOut !== undefined) {
          return (
            <ErrorBar key={`signed-out:${primarySignedOut.id}`} tone="warning">
              <span className={css.lineText}>{`${primarySignedOut.label} · ${t('connState.expired')} — ${problemLine(primarySignedOut)}`}</span>
              {primarySignedOut.editable && (
                <Button variant="secondary" size="xs" disabled={viewOnly !== undefined} onClick={() => { onConnect(primarySignedOut) }}>
                  {t('dir.signInAgain')}
                </Button>
              )}
            </ErrorBar>
          )
        }
        if (primaryUnreachable !== undefined) {
          return (
            <ErrorBar key={`unreachable:${primaryUnreachable.id}`} tone="warning">
              <span className={css.lineText}>{`${primaryUnreachable.label} · ${t('connState.unreachable')} — ${problemLine(primaryUnreachable)}`}</span>
              {commands !== undefined && (
                <Button
                  variant="secondary"
                  size="xs"
                  icon={<IconRefreshOutlineRegular size={14} />}
                  disabled={viewOnly !== undefined}
                  onClick={() => { void run(commands.check(primaryUnreachable.id)) }}
                >
                  {t('retry')}
                </Button>
              )}
            </ErrorBar>
          )
        }
        if (primaryMcpSignin !== undefined) {
          const plainReason = plainErrorSentence(t, primaryMcpSignin.connNote, 'fail.signed-out')
          return (
            <ErrorBar key={primaryMcpSignin.id} tone="warning">
              <span className={css.lineText}>{`${t('connState.expired')} — ${plainReason}`}</span>
              {mcpCommands !== undefined && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={viewOnly !== undefined}
                  onClick={() => { void mcpCommands.reauth(primaryMcpSignin.id) }}
                >
                  {t('reauthorize')}
                </Button>
              )}
            </ErrorBar>
          )
        }
        return null
      })()}

      <AppExamples t={t} name={productName} mark={mark} examples={exampleTexts} onTry={onTry} />

      {look !== undefined && app !== undefined && commands !== undefined && (
        <section className={css.block} aria-label={t('app.live')}>
          {current === undefined ? (
            <div className={css.upcoming}>
              <ul className={css.upcomingList}>
                {look.views.map(view => <li key={view.id}>{local(view.title, zh)}</li>)}
              </ul>
              <p className={css.meta}>{t('app.liveLater', { name: productName })}</p>
            </div>
          ) : (
            <>
              {(app.id === 'wechat' || app.id === 'qq') && (
                <LiveSyncGuide
                  key={current.id}
                  t={t}
                  appId={app.id}
                  connection={current}
                  commands={commands}
                  onSynced={() => { setLiveSyncRevision(v => v + 1) }}
                />
              )}
              <LiveViews
                key={`${current.id}:${String(liveSyncRevision)}`}
                app={app}
                connection={current}
                remote={commands.live}
                end={accountPickerMenu(true)}
              />
            </>
          )}
        </section>
      )}

      <section className={css.block} aria-label={t('app.whatItCanDo')}>
        <h2 className={css.blockTitle}>
          <span>{t('app.whatItCanDo')}</span>
          {totalKnownTools > 0 && <span className={css.count}>{totalKnownTools}</span>}
          {current !== undefined && look === undefined && (
            <span className={css.side}>
              {connections.length > 1
                ? accountPickerMenu(false)
                : <span className={css.meta}>{t('app.forAccount', { name: current.label })}</span>}
            </span>
          )}
        </h2>
        {current !== undefined && look?.scope !== undefined && commands !== undefined && (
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
          const operations = nativeOps.filter(operation => operation.effect === effect)
          if (operations.length === 0) return null
          return (
            <div key={effect} role="group" aria-label={t(`effect.group.${effect}`)}>
              {operations.map((operation) => {
                const title = local(operation.title, zh)
                const configured = current?.rules[operation.id] ?? (effect === 'read' ? 'allow' : 'ask')
                const rule = operation.requireApproval === true && configured !== 'block' ? 'ask' : configured
                return (
                  <div key={operation.id} className={css.line}>
                    <div className={css.lineText}>{title}</div>
                    <span className={css.effect}>{t(`effect.${effect}`)}</span>
                    {current !== undefined && (
                      <kit.Menu
                        align="end"
                        items={RULES.filter(item => item !== 'allow' || operation.requireApproval !== true).map(item => ({
                          id: item,
                          label: t(`rule.${item}`),
                          checked: rule === item,
                          role: 'menuitemradio',
                          onSelect: () => {
                            if (item === 'allow' && rule !== 'allow' && (effect === 'send' || effect === 'delete')) {
                              setAllowing({ operations: [operation.id], title })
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
        {mcpTools.map(tool => (
          <div key={tool.name} className={css.line}>
            <div className={css.lineText}>
              <div className={css.code}>{tool.name}</div>
              {tool.desc !== undefined && <div className={css.meta}>{tool.desc}</div>}
            </div>
            {tool.permKey !== undefined && <span className={css.effect}>{t(tool.permKey)}</span>}
          </div>
        ))}
        {mcpToolsPending && (
          <p className={css.empty}>
            <span>{t('toolsAfterConnect')}</span>
          </p>
        )}
      </section>

      {(triggers.length > 0 || app === undefined) && (
        <section className={css.block} aria-label={t('app.events')}>
          <h2 className={css.blockTitle}>
            <span>{t('app.events')}</span>
            {triggers.length > 0 && <span className={css.count}>{triggers.length}</span>}
          </h2>
          {triggers.length === 0 ? (
            <p className={css.empty}><span>{t('app.noEvents')}</span></p>
          ) : (
            triggers.map((trigger: TriggerView) => (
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
            ))
          )}
        </section>
      )}

      <section className={css.block} aria-label={t('app.whoMayUse')}>
        <h2 className={css.blockTitle}>{t('app.whoMayUse')}</h2>
        {connections.length === 0 && installedMcp.length === 0 && (
          <p className={css.empty}>
            <span>{t('app.noAccountAccess')}</span>
          </p>
        )}
        {connections.map((connection) => {
          const verified = isConnectionVerified(connection)
          const signedOut = isConnectionSignedOut(connection)
          const unreachable = isConnectionUnreachable(connection)
          const unverified = !verified && !signedOut && !unreachable
          return (
            <div key={connection.id} className={css.line} role="group" aria-label={connection.label}>
              <Status tone={verified ? 'ok' : 'warn'} />
              <div className={css.lineText}>
                <div className={css.lineName}>
                  <span>{connection.label}</span>
                  {verified && <Tag tone="success">{t('connected')}</Tag>}
                  {unreachable && <Tag tone="warning">{t('connState.unreachable')}</Tag>}
                  {signedOut && <Tag tone="warning">{t('connState.expired')}</Tag>}
                  {unverified && <Tag tone="neutral">{t('connState.unverified')}</Tag>}
                </div>
                <div className={css.meta}>{problemLine(connection)}</div>
              </div>
              {signedOut && connection.editable && (
                <Button size="sm" variant="secondary" onClick={() => { onConnect(connection) }}>{t('dir.signInAgain')}</Button>
              )}
              {unreachable && commands !== undefined && (
                <Button size="sm" variant="secondary" disabled={viewOnly !== undefined} onClick={() => { void run(commands.check(connection.id)) }}>
                  {t('retry')}
                </Button>
              )}
              {unverified && commands !== undefined && (
                <Button size="sm" variant="ghost" disabled={viewOnly !== undefined} onClick={() => { void run(commands.check(connection.id)) }}>
                  {t('account.check')}
                </Button>
              )}
              <kit.Menu
                align="end"
                items={(['member', 'space'] as const).map(access => ({
                  id: access,
                  label: t(`access.${access}`),
                  checked: connection.access === access,
                  role: 'menuitemradio',
                  onSelect: () => { if (commands !== undefined) void run(commands.update(connection.id, { access })) },
                }))}
                trigger={trigger => (
                  <Button
                    {...trigger}
                    size="sm"
                    variant="secondary"
                    disabled={!connection.editable || commands === undefined}
                    aria-label={t('account.accessFor', { name: connection.label, access: t(`access.${connection.access}`) })}
                  >
                    {t(`access.${connection.access}`)}<ChevronDown size={14} aria-hidden="true" />
                  </Button>
                )}
              />
              {commands !== undefined && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!connection.editable || viewOnly !== undefined}
                  onClick={() => { setRemoving(connection) }}
                >
                  {t('disconnect')}
                </Button>
              )}
              {connection.editable && <MoreMenu label={t('dir.moreFor', { name: connection.label })} items={accountMenu(connection)} />}
            </div>
          )
        })}
        {installedMcp.map((server) => {
          const ok = server.on && server.conn === 'ok'
          const signedOut = server.on && server.conn === 'signin'
          const unreachable = server.on && server.conn === 'error'
          const unverified = server.on && server.conn === undefined
          return (
            <div key={server.id} className={css.line} role="group" aria-label={server.name}>
              <Status tone={ok ? 'ok' : !server.on ? 'off' : 'warn'} />
              <div className={css.lineText}>
                <div className={css.lineName}>
                  <span>{server.name}</span>
                  {ok && <Tag tone="success">{t('connected')}</Tag>}
                  {!server.on && <Tag tone="neutral">{t('dir.off')}</Tag>}
                  {signedOut && <Tag tone="warning">{t('connState.expired')}</Tag>}
                  {unreachable && <Tag tone="warning">{t('connState.unreachable')}</Tag>}
                  {unverified && <Tag tone="neutral">{t('connState.unverified')}</Tag>}
                </div>
                <div className={css.meta}>
                  {server.transport === 'stdio' ? t('connectorTransportStdio') : t('connectorTransportHttp')}
                  {server.url !== undefined ? ` · ${server.url}` : server.command !== undefined ? ` · ${server.command}` : ''}
                </div>
              </div>
              {mcpCommands !== undefined && server.on && (
                <Button size="sm" variant="ghost" disabled={viewOnly !== undefined} onClick={() => { void mcpCommands.testConnector(server.id) }}>
                  {t('testConnection')}
                </Button>
              )}
              {mcpCommands !== undefined && (
                server.on ? (
                  <Button size="sm" variant="secondary" disabled={viewOnly !== undefined} onClick={() => { void mcpCommands.setEnabled(server.id, false) }}>
                    {t('disconnect')}
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" disabled={viewOnly !== undefined} onClick={() => { void mcpCommands.setEnabled(server.id, true) }}>
                    {t('dir.turnOn')}
                  </Button>
                )
              )}
              {mcpCommands !== undefined && (
                <Button size="sm" variant="danger" disabled={viewOnly !== undefined} onClick={() => { setRemovingMcp(server) }}>
                  {t('removeAction')}
                </Button>
              )}
            </div>
          )
        })}
        {(connections.length > 0 || installedMcp.length > 0) && agents.length > 0 && (
          <div role="group" aria-label={t('app.agentAccess')}>
            {agents.map((agent) => {
              const nativeAllowed = connections.some(c => (c.agents ?? []).includes(agent.id))
              const mcpAllowed = installedMcp.some((server) => {
                const perm = agent.perms?.[server.id]
                return perm === undefined ? (server.agents ?? []).includes(agent.id) : perm !== 'off'
              })
              const allowed = nativeAllowed || mcpAllowed
              return (
                <div key={agent.id} className={css.line}>
                  <kit.AgentAvatar live={false} agentId={agent.id} name={agent.name} avatar={agent.avatar} size={24} presence={false} />
                  <div className={css.lineText}>
                    <div className={css.lineName}>{agent.name}</div>
                    <div className={css.meta}>{t('app.agentAccessHint')}</div>
                  </div>
                  <Switch
                    label={t('enable', { name: agent.name })}
                    checked={allowed}
                    disabled={viewOnly !== undefined}
                    onChange={(nextOn) => {
                      if (connections.length > 0) void toggleNativeAgent(agent.id, nextOn)
                      if (installedMcp.length > 0 && mcpCommands !== undefined) void toggleMcpAgent(agent.id, nextOn)
                    }}
                  />
                </div>
              )
            })}
          </div>
        )}
      </section>

      {app !== undefined && commands !== undefined && (
        <section className={css.block} aria-label={t('app.recent')}>
          <h2 className={css.blockTitle}>{t('app.recent')}</h2>
          {current === undefined ? (
            <p className={css.empty}>
              <span>{t('app.recentConnect')}</span>
            </p>
          ) : (
            <Receipts
              key={current.id}
              t={t}
              app={app}
              connection={current}
              commands={commands}
              nameById={nameById}
              onTry={firstExample === undefined ? undefined : () => { onTry(firstExample) }}
            />
          )}
        </section>
      )}

      <section className={css.block} aria-label={t('app.settings')}>
        <h2 className={css.blockTitle}>{t('app.settings')}</h2>
        {current !== undefined && current.editable && app?.polls && commands !== undefined && (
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
        {!localChat && current !== undefined && current.editable && app?.family === 'messages' && commands !== undefined && (() => {
          const sendOps = nativeOps.filter(op => op.effect === 'send' && op.requireApproval !== true)
          if (sendOps.length === 0) return null
          const autoSendEnabled = sendOps.every(op => current.rules[op.id] === 'allow')
          return (
            <div className={css.line}>
              <div className={css.lineText}>
                <div className={css.lineName}>{t('app.autoSend')}</div>
                <div className={css.meta}>{t('app.autoSendDesc')}</div>
              </div>
              <Switch
                label={t('app.autoSend')}
                checked={autoSendEnabled}
                disabled={viewOnly !== undefined}
                onChange={(nextOn) => {
                  if (nextOn) {
                    setAllowing({ operations: sendOps.map(op => op.id), title: t('app.autoSend') })
                  } else {
                    setRules(Object.fromEntries(sendOps.map(op => [op.id, 'ask' as const])))
                  }
                }}
              />
            </div>
          )
        })()}
        {!localChat && app?.webhook !== undefined && current !== undefined && current.editable && commands !== undefined && (
          <Deliveries key={current.id} t={t} setup={local(app.webhook, zh)} connection={current} commands={commands} />
        )}
        {(!desktop || current?.method === 'onebot') && app?.id === 'qq' && onHookSecret !== undefined && (
          <div className={css.onebotSettings} role="group" aria-label={t('channel.onebotEndpoint')}>
            <div className={css.label}>{t('channel.onebotEndpoint')}</div>
            <HookSecret t={t} address={onebotUrl} hint={t('channel.onebotHint')} disabled={viewOnly !== undefined} onCreate={onHookSecret} />
          </div>
        )}
        {isColab && (
          <div className={css.colabCard}>
            <p>{t('connect.colabIntro')}</p>
            <p className={css.help}>{t('connect.colabPrivacy')}</p>
          </div>
        )}
        <dl className={css.kv}>
          <dt>{t('info.cost')}</dt><dd>{t(costKey(productCost))}</dd>
          {entry !== undefined && <><dt>{t('info.licence')}</dt><dd>{entry.license}</dd></>}
          <dt>{t('info.data')}</dt>
          <dd>
            {app?.server.kind === 'fixed'
              ? t('info.data.fixed', { url: app.server.url ?? productName })
              : isColab
                ? t('info.data.fixed', { url: 'https://colab.research.google.com' })
                : mcpTemplate !== undefined && mcpTemplate.transport === 'streamable-http'
                  ? t('info.data.fixed', { url: mcpTemplate.target })
                  : t('info.data.own')}
          </dd>
          {app !== undefined && <><dt>{t('info.tested')}</dt><dd>{app.tested}</dd></>}
          {installedMcp.map(server => (
            server.mcpRevision === undefined ? null : (
              <Fragment key={`${server.id}:rev`}>
                <dt>{t('mcpRevision')}</dt>
                <dd>{server.mcpRevision}</dd>
              </Fragment>
            )
          ))}
          {installedMcp.map(server => (
            server.cwd === undefined || server.cwd === '' ? null : (
              <Fragment key={`${server.id}:cwd`}>
                <dt>{t('workingDirLabel')}</dt>
                <dd className={css.code}>{server.cwd}</dd>
              </Fragment>
            )
          ))}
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
          onConfirm={() => {
            const { operations: opIds } = allowing
            setAllowing(null)
            setRules(Object.fromEntries(opIds.map(id => [id, 'allow' as const])))
          }}
        >
          {t('allow.body', { name: allowing.title, account: current.label, app: productName })}
        </ConfirmDialog>
      )}
      {removing !== null && commands !== undefined && (
        <ConfirmDialog
          soft
          title={t('disconnect.title', { name: removing.label })}
          confirmLabel={t('disconnect')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setRemoving(null) }}
          onConfirm={() => { const { id } = removing; setRemoving(null); void run(commands.disconnect(id)) }}
        >
          {t('disconnect.body', { account: removing.account === '' ? removing.label : removing.account, app: productName })}
        </ConfirmDialog>
      )}
      {removingMcp !== null && mcpCommands !== undefined && (
        <ConfirmDialog
          soft
          title={t('remove', { name: removingMcp.name })}
          confirmLabel={t('removeAction')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setRemovingMcp(null) }}
          onConfirm={() => { const { id } = removingMcp; setRemovingMcp(null); void mcpCommands.remove(id) }}
        >
          {t('callsInFlightFinishFirst')}
        </ConfirmDialog>
      )}
      {renaming !== null && commands !== undefined && (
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
      {failure !== null && <ErrorBar onDismiss={() => { setFailure(null) }}>{failureText(t, failure)}</ErrorBar>}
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

function Receipts({ t, app, connection, commands, nameById, onTry }: {
  readonly t: CustomizeT
  readonly app: AppView
  readonly connection: ConnectionView
  readonly commands: AppsCommands
  readonly nameById: ReadonlyMap<string, string>
  readonly onTry?: (() => void) | undefined
}): ReactNode {
  const zh = t('locale.code') === 'zh'
  const lang = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(lang)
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
        const actorDisplay = nameById.get(receipt.by.id) ?? formatUiPrimitiveText(receipt.by.kind === 'agent' ? 'gone.agent' : 'gone.person', undefined, t('app.recent'))
        const approverDisplay = receipt.approvedBy === undefined ? undefined : (nameById.get(receipt.approvedBy) ?? formatUiPrimitiveText('gone.person', undefined, t('app.recent')))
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
                {t(`receipt.by.${receipt.by.kind}`, { id: actorDisplay })}
                {approverDisplay === undefined ? '' : ` · ${t('receipt.approvedBy', { id: approverDisplay })}`}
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
