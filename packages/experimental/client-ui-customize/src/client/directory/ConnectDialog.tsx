/**
 * Unified connect dialog for every app, regardless of how it connects (embedded `wechatauto-replica` for WeChat,
 * OneBot / local QQ bridge with inline QR sign-in, access token, bot credentials, OAuth 2.0, Google Colab,
 * remote MCP server, or local MCP program).
 * Multiple connection ways appear inside one scrollable radio list, with the recommended way first.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, Eye, EyeOff } from 'lucide-react'
import { ErrorBar, Button, Dialog, IconButton, Input, SegmentedControl, Switch, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues, ConnectionView, OperationRule } from '@moonweaveai/orsus-experimental-integrations/types'
import { safeWebUrl } from '../app-views/fields.ts'
import type { InstallPluginOptions, Outcome, PluginAccessLevel } from '../controller.ts'
import { splitCommandTokens } from '../InternetInstallDialog.tsx'
import type { CustomizeT } from '../locales.ts'
import type { DirectoryKey } from './locales.ts'
import type { McpConnectorTemplate } from '../mcp-templates.ts'
import { failureField, failureText, plainErrorSentence } from './failure.ts'
import { connectDesktopChat, desktopChatRequest } from './desktop-chat.ts'
import { local } from './model.ts'
import type { AppsCommands, AppsFailure } from './source.ts'
import css from './directory.module.css'

/** Time between two questions about a sign-in in the browser. */
export const SIGN_IN_POLL_MS = 2000

/** The Host's answer that carries Google's sign-in page of the official Colab tool. */
const COLAB_SIGN_IN = /^\[ORSUS_COLAB_SIGN_IN\] flow=(\S+) url=(https:\/\/accounts\.google\.com\/\S+)$/

/** Status of Orsus's built-in silent background NTQQ capture / managed provider. */
export interface LocalQqSilentStatus {
  readonly runtime: 'ready' | 'disabled' | 'unavailable'
  readonly online: boolean
  readonly bridgeActive?: boolean | undefined
  readonly providerState?: string | undefined
  readonly account?: string | undefined
  readonly qrPngBase64?: string | undefined
}

/** Client bridge to `remote.messages` silent local NTQQ status and actions. */
export interface LocalWechatClient {
  /** Inspect the built-in silent local NTQQ bridge / managed provider without triggering UI OCR. */
  qqStatus?(signal: AbortSignal): Promise<LocalQqSilentStatus | undefined>
  /** Start, prepare, stop, or refresh QR for the built-in silent NTQQ provider. */
  qqAction?(action: 'prepare' | 'start' | 'stop' | 'login', signal: AbortSignal): Promise<LocalQqSilentStatus | undefined>
}

/** Commands for connecting, testing, and managing MCP routes inside the unified app page and dialog. */
export interface McpAppCommands {
  install(id: string, options?: InstallPluginOptions): Promise<Outcome>
  testConnector(id: string, options?: InstallPluginOptions): Promise<Outcome>
  setEnabled(id: string, on: boolean): Promise<Outcome>
  remove(id: string): Promise<Outcome>
  reauth(id: string): Promise<Outcome>
  setAccess(agent: string, plugin: string, level: PluginAccessLevel): Promise<Outcome>
}

/** Props of {@link ConnectDialog}. */
export interface ConnectDialogProps {
  readonly t: CustomizeT
  /** Native app definition when available. */
  readonly app?: AppView | undefined
  /** Curated MCP connector template when available. */
  readonly mcpTemplate?: McpConnectorTemplate | undefined
  /** Display name fallback when connecting an MCP-only entry without a native AppView. */
  readonly fallbackName?: string | undefined
  /** Fallback MCP connector id (such as `mcp:custom`) when neither `app` nor `mcpTemplate` is set. */
  readonly fallbackMcpId?: string | undefined
  readonly mark?: string | undefined
  readonly commands?: AppsCommands | undefined
  readonly mcpCommands?: McpAppCommands | undefined
  /** Automatically enable the local messages plugin/runtime when disabled; absent when unavailable in the profile. */
  readonly onEnableLocalMessages?: (() => Promise<boolean>) | undefined
  /** Optional local WeChat & NTQQ client (`remote.messages`). */
  readonly localWechat?: LocalWechatClient | undefined
  /** Connection that signs in again; absent for a new account. */
  readonly existing?: ConnectionView | undefined
  readonly onClose: () => void
}

type State =
  | { readonly status: 'edit'; readonly failure?: AppsFailure | undefined; readonly customError?: string | undefined }
  | { readonly status: 'working' }
  | { readonly status: 'waiting'; readonly flow: string; readonly url: string; readonly code?: string | undefined }
  | { readonly status: 'done'; readonly account: string; readonly notice?: DirectoryKey | undefined }

type ConnectionWay =
  | { readonly kind: 'native'; readonly id: string; readonly label: string; readonly method: AppView['auth'][number] }
  | { readonly kind: 'mcp'; readonly id: string; readonly label: string; readonly auth: 'oauth' | 'apikey' | 'local' }

const READY_MARKER_PREFIX = 'orsus-ready:'

function parseReadyPlaceholderAccounts(placeholder: string | undefined): readonly string[] {
  if (placeholder === undefined || !placeholder.startsWith(READY_MARKER_PREFIX)) return []
  const [accountsPart = ''] = placeholder.slice(READY_MARKER_PREFIX.length).split('|')
  return accountsPart.split(',').map(item => item.trim()).filter(Boolean)
}

function parseReadyPlaceholderMeta(placeholder: string | undefined): Readonly<Record<string, string>> {
  if (placeholder === undefined || !placeholder.startsWith(READY_MARKER_PREFIX)) return {}
  const parts = placeholder.slice(READY_MARKER_PREFIX.length).split('|').slice(1)
  const out: Record<string, string> = {}
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1)
  }
  return out
}

const LOCAL_DB_METHODS = new Set(['local-qq', 'wechatauto'])

/** One plain line under a QQ way of signing in, keyed by app and way. */
const WAY_HINTS: Readonly<Record<string, DirectoryKey>> = {
  'qq:native:bot': 'connect.way.qqBot',
  'qq:native:local-qq': 'connect.way.qqLocal',
  'qq:native:onebot': 'connect.way.qqOnebot',
}

function defaultAddressForMethod(app: AppView | undefined, methodId: string | undefined): string {
  if (app === undefined) return ''
  if (app.id === 'wechat') return 'https://local.wechat.orsus'
  if (app.id === 'qq') {
    if (methodId === undefined || methodId === 'local-qq') return 'https://local.qq.orsus'
    if (methodId === 'onebot') return 'http://127.0.0.1:3000'
    if (methodId === 'bot') return 'https://api.sgroup.qq.com'
  }
  if (app.id === 'dingtalk' && methodId === 'webhook-bot') {
    return 'https://oapi.dingtalk.com'
  }
  return app.server.url ?? ''
}

/** Join the address a member typed with the token page of the app. */
function helpAddress(base: string, path: string): string | undefined {
  const trimmed = base.trim().replace(/\/+$/, '')
  return /^https?:\/\/[^/]+/i.test(trimmed) ? safeWebUrl(`${trimmed}/${path.replace(/^\/+/, '')}`) : undefined
}

/**
 * Render the unified connect dialog.
 * @param props - app and/or MCP template, commands, optional local messaging bridge client, and re-auth connection.
 * @returns the dialog.
 */
export function ConnectDialog({
  t, app, mcpTemplate, fallbackName, fallbackMcpId, mark, commands, mcpCommands, localWechat,
  onEnableLocalMessages, existing, onClose,
}: ConnectDialogProps): ReactNode {
  const zh = t('locale.code') === 'zh'
  const productName = app?.name ?? mcpTemplate?.name ?? fallbackName ?? 'App'
  const isColab = app?.id === 'colab'

  const ways = useMemo<readonly ConnectionWay[]>(() => {
    const list: ConnectionWay[] = []
    if (app !== undefined && commands !== undefined) {
      for (const method of app.auth) {
        list.push({ kind: 'native', id: `native:${method.id}`, label: local(method.label, zh), method })
      }
    }
    if (existing === undefined && mcpCommands !== undefined && (mcpTemplate !== undefined || app === undefined)) {
      if (app !== undefined && mcpTemplate !== undefined) {
        list.push({ kind: 'mcp', id: `mcp:${mcpTemplate.auth}`, label: t('connect.mcpWay'), auth: mcpTemplate.auth })
      } else {
        const rec = mcpTemplate?.auth ?? 'oauth'
        const ordered: readonly ('oauth' | 'apikey' | 'local')[] = rec === 'local'
          ? ['local', 'oauth', 'apikey']
          : rec === 'apikey'
            ? ['apikey', 'oauth', 'local']
            : ['oauth', 'apikey', 'local']
        for (const mode of ordered) {
          const label = mode === 'oauth' ? t('connectorOauth') : mode === 'apikey' ? t('connectorApiKey') : t('connectorLocal')
          list.push({ kind: 'mcp', id: `mcp:${mode}`, label, auth: mode })
        }
      }
    }
    return list
  }, [app, commands, existing, mcpCommands, mcpTemplate, t, zh])

  const initialWayId = existing !== undefined && app !== undefined
    ? `native:${existing.method}`
    : ways[0]?.id ?? ''
  const [wayId, setWayId] = useState(initialWayId)
  const way = ways.find(item => item.id === wayId) ?? ways[0]

  const initialNativeMethodId = way?.kind === 'native' ? way.method.id : undefined
  const [baseUrl, setBaseUrl] = useState(() => existing?.baseUrl ?? defaultAddressForMethod(app, initialNativeMethodId))
  const [values, setValues] = useState<AuthValues>({})
  const [access, setAccess] = useState<'member' | 'space'>(existing?.access ?? 'member')
  const [autoSend, setAutoSend] = useState(false)
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())

  // Built-in silent NTQQ status (`remote.messages.status` / `qq`).
  const [qqSilent, setQqSilent] = useState<LocalQqSilentStatus | undefined>(undefined)
  const [qqActionBusy, setQqActionBusy] = useState(false)
  const qqAutoEnableTried = useRef(false)
  const onEnableLocalMessagesRef = useRef(onEnableLocalMessages)
  onEnableLocalMessagesRef.current = onEnableLocalMessages

  // MCP connection fields (used when a `kind: 'mcp'` way is selected).
  const [mcpTarget, setMcpTarget] = useState(mcpTemplate?.target ?? '')
  const [mcpToken, setMcpToken] = useState('')
  const [mcpEnvText, setMcpEnvText] = useState('')
  const [mcpTestStatus, setMcpTestStatus] = useState<string | null>(null)
  const [testingMcp, setTestingMcp] = useState(false)

  const [state, setState] = useState<State>({ status: 'edit' })
  // A Colab sign-in that waits for the code Google's page shows.
  const [colabPage, setColabPage] = useState<{ readonly flow: string; readonly url: string } | undefined>(undefined)
  const [colabCode, setColabCode] = useState('')
  const flow = useRef<string | undefined>(undefined)
  const alive = useRef(true)
  const isClosed = (): boolean => !alive.current

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (flow.current !== undefined && commands !== undefined) void commands.signInCancel(flow.current)
    }
  }, [commands])

  const nativeMethod = way?.kind === 'native' ? way.method : undefined
  const isLocalDbMethod = nativeMethod !== undefined && LOCAL_DB_METHODS.has(nativeMethod.id)
  const automaticDesktop = isLocalDbMethod && desktopChatRequest(app)?.method === nativeMethod.id
  const isWechatAuto = app?.id === 'wechat' && nativeMethod?.id === 'wechatauto'
  const isQqLocalBridge = !automaticDesktop && app?.id === 'qq' && nativeMethod?.id === 'local-qq'
  const wechatReadyAccounts = useMemo(
    () => (isWechatAuto
      ? parseReadyPlaceholderAccounts(nativeMethod.fields.find(f => f.key === 'account')?.placeholder)
      : []),
    [isWechatAuto, nativeMethod],
  )
  const qqReadyAccounts = useMemo(
    () => (isQqLocalBridge
      ? parseReadyPlaceholderAccounts(nativeMethod.fields.find(f => f.key === 'localQqAccount')?.placeholder)
      : []),
    [isQqLocalBridge, nativeMethod],
  )
  const localReadyMeta = useMemo(
    () => parseReadyPlaceholderMeta(
      nativeMethod?.fields.find(f => f.key === 'localQqAccount')?.placeholder,
    ),
    [nativeMethod],
  )
  const isQqAuto = isQqLocalBridge && (
    localReadyMeta['liveSync'] === 'active'
    || localReadyMeta['liveSync'] === 'active-qqauto'
  )

  useEffect(() => {
    if (!isWechatAuto || existing !== undefined || wechatReadyAccounts.length === 0) return
    setValues((current) => {
      if ((current['account'] ?? '').trim() !== '') return current
      return { ...current, account: wechatReadyAccounts[0] ?? '' }
    })
  }, [existing, isWechatAuto, wechatReadyAccounts])

  useEffect(() => {
    if (!isQqAuto || existing !== undefined || qqReadyAccounts.length === 0) return
    setValues((current) => {
      if ((current['localQqAccount'] ?? '').trim() !== '') return current
      return { ...current, localQqAccount: qqReadyAccounts[0] ?? '' }
    })
  }, [existing, isQqAuto, qqReadyAccounts])

  // Inspect built-in silent local NTQQ bridge/provider status and auto-enable local messages when turned off.
  useEffect(() => {
    if (!isQqLocalBridge || isQqAuto || localWechat === undefined || existing !== undefined) return
    const controller = new AbortController()
    const cancelled = (): boolean => controller.signal.aborted || !alive.current
    const initial = localWechat.qqStatus?.(controller.signal)
    if (initial === undefined) return
    void initial.then(async (status) => {
      if (cancelled()) return
      const enableLocal = onEnableLocalMessagesRef.current
      if (status?.runtime === 'disabled' && enableLocal !== undefined && !qqAutoEnableTried.current) {
        qqAutoEnableTried.current = true
        const enabled = await enableLocal().catch(() => false)
        if (cancelled()) return
        if (enabled) {
          const refreshed = await (localWechat.qqStatus?.(controller.signal) ?? Promise.resolve(status)).catch(() => status)
          if (!cancelled()) setQqSilent(refreshed)
          return
        }
      }
      setQqSilent(status)
    }, () => {
      if (!cancelled()) setQqSilent(undefined)
    })
    return () => { controller.abort() }
  }, [existing, isQqLocalBridge, localWechat])

  const completeNativeConnect = async (submitValues: AuthValues): Promise<void> => {
    if (app === undefined || commands === undefined || way?.kind !== 'native') return
    let finalValues = submitValues
    if (isLocalDbMethod) {
      const padded: Record<string, string> = { ...finalValues }
      for (const f of way.method.fields) {
        if (padded[f.key] === undefined) padded[f.key] = ''
      }
      if (isQqAuto && (padded['localQqAccount'] ?? '').trim() === '' && qqReadyAccounts[0] !== undefined) {
        padded['localQqAccount'] = qqReadyAccounts[0]
      }
      if (automaticDesktop) padded['desktopPreview'] = 'enabled'
      finalValues = padded
    }
    const effectiveUrl = isLocalDbMethod ? defaultAddressForMethod(app, way.method.id) : baseUrl.trim()
    const input = {
      app: app.id,
      method: way.method.id,
      values: finalValues,
      access,
      ...(typedAddress && effectiveUrl !== '' ? { baseUrl: effectiveUrl } : {}),
    }
    if (automaticDesktop) {
      const result = await connectDesktopChat(commands, input, existing)
      if (!alive.current) return
      if (result.ok) finish(result.value.connection.account, result.value.notice)
      else setState({ status: 'edit', failure: result })
      return
    }
    const answer = existing === undefined ? await commands.connect(input) : await commands.check(existing.id, finalValues)
    if (!alive.current) return
    if (answer.ok) {
      if (existing === undefined && app.family === 'messages') {
        const patch: { watch?: boolean; rules?: Record<string, OperationRule> } = {}
        if (app.polls) patch.watch = true
        if ((!isLocalDbMethod || isWechatAuto || isQqAuto) && autoSend && autoSendOps.length > 0) {
          patch.rules = Object.fromEntries(autoSendOps.map(op => [op.id, 'allow' as const]))
        }
        if (patch.watch !== undefined || patch.rules !== undefined) {
          await commands.update(answer.value.id, patch)
          if (isClosed()) return
        }
      }
      finish(answer.value.account)
    } else {
      setState({ status: 'edit', failure: answer })
    }
  }

  const triggerQqSilentAction = async (action: 'prepare' | 'start' | 'stop' | 'login'): Promise<void> => {
    if (localWechat?.qqAction === undefined || qqActionBusy) return
    setQqActionBusy(true)
    const controller = new AbortController()
    try {
      const next = await localWechat.qqAction(action, controller.signal)
      if (alive.current && next !== undefined) setQqSilent(next)
    } catch (_err) {
      // Unavailable status remains visible without leaking raw errors.
    } finally {
      if (alive.current) setQqActionBusy(false)
    }
  }

  const finish = (accountName: string, notice?: DirectoryKey): void => {
    flow.current = undefined
    setValues({})
    setMcpToken('')
    setMcpEnvText('')
    setState({ status: 'done', account: accountName, notice })
  }

  useEffect(() => {
    if (state.status !== 'waiting' || commands === undefined) return
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const ask = async (): Promise<void> => {
      const answer = await commands.signInState(state.flow)
      if (stopped) return
      if (!answer.ok) { flow.current = undefined; setState({ status: 'edit', failure: answer }); return }
      if (answer.value.status === 'connected') {
        finish(answer.value.connection.account)
        return
      }
      if (answer.value.status === 'failed') {
        flow.current = undefined
        setState({ status: 'edit', failure: { ok: false, reason: answer.value.problem, message: answer.value.message } })
        return
      }
      timer = setTimeout(() => { void ask() }, SIGN_IN_POLL_MS)
    }
    timer = setTimeout(() => { void ask() }, SIGN_IN_POLL_MS)
    return () => { stopped = true; clearTimeout(timer) }
  }, [state, commands])

  const typedAddress = way?.kind === 'native' && app !== undefined
    && (app.server.kind === 'typed' || app.server.kind === 'editable')
  const showAddressField = !isColab && typedAddress && !isLocalDbMethod && !(app.id === 'qq' && nativeMethod?.id === 'bot')

  const autoSendOps = useMemo(
    () => (app?.family === 'messages'
      ? app.operations.filter(op => op.effect === 'send' && op.requireApproval !== true)
      : []),
    [app],
  )

  const selectWay = (nextId: string): void => {
    setWayId(nextId)
    setValues({})
    setMcpTestStatus(null)
    const picked = ways.find(item => item.id === nextId)
    if (picked?.kind === 'native') {
      setBaseUrl(defaultAddressForMethod(app, picked.method.id))
    } else if (picked?.kind === 'mcp' && mcpTemplate !== undefined) {
      const matchesTpl = (picked.auth === 'local') === (mcpTemplate.transport === 'stdio')
      setMcpTarget(matchesTpl ? mcpTemplate.target : '')
    }
    setState({ status: 'edit' })
  }

  const buildMcpPayload = (): { readonly id: string; readonly options: InstallPluginOptions } | { readonly error: string } => {
    if (way?.kind !== 'mcp') return { error: t('fail.invalid-input') }
    const id = mcpTemplate?.id ?? fallbackMcpId ?? `mcp:${(app?.id ?? productName).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`
    const trimmed = mcpTarget.trim()
    if (way.auth === 'local') {
      const { command, args } = splitCommandTokens(trimmed)
      if (command === '') return { error: t('connectorTestInvalidCmd') }
      const env: Record<string, string> = {}
      for (const line of mcpEnvText.split('\n')) {
        const eq = line.indexOf('=')
        if (eq > 0) {
          const k = line.slice(0, eq).trim()
          const v = line.slice(eq + 1).trim()
          if (k !== '') env[k] = v
        }
      }
      return {
        id,
        options: {
          auth: 'local',
          transport: 'stdio',
          target: command,
          ...(args.length > 0 ? { args } : {}),
          ...(Object.keys(env).length > 0 ? { env } : {}),
          ...(mcpTemplate === undefined ? {} : { category: mcpTemplate.category }),
        },
      }
    }
    if (!/^https?:\/\/\S+$/iu.test(trimmed)) return { error: t('connectorTestInvalidUrl') }
    const headerKey = mcpTemplate?.headerKey ?? 'Authorization'
    const tokenVal = mcpToken.trim()
    const headers = way.auth === 'apikey' && tokenVal !== ''
      ? { [headerKey]: headerKey.toLowerCase() === 'authorization' && !tokenVal.includes(' ') ? `Bearer ${tokenVal}` : tokenVal }
      : undefined
    return {
      id,
      options: {
        auth: way.auth,
        transport: 'streamable-http',
        target: trimmed,
        ...(headers === undefined ? {} : { headers }),
        ...(mcpTemplate === undefined ? {} : { category: mcpTemplate.category }),
      },
    }
  }

  const missing = isColab
    ? commands === undefined || (colabPage !== undefined && colabCode.trim() === '')
    : way === undefined
      ? true
      : way.kind === 'native'
        ? (way.method.fields.some(field => field.required !== false && (values[field.key] ?? '').trim() === '')
          || (app?.server.kind === 'typed' && showAddressField && baseUrl.trim() === ''))
        : (mcpTarget.trim() === '' || (way.auth === 'apikey' && mcpToken.trim() === ''))

  const busy = state.status === 'working' || state.status === 'waiting' || testingMcp

  const runMcpTest = async (): Promise<void> => {
    if (mcpCommands === undefined || way?.kind !== 'mcp') return
    setMcpTestStatus(null)
    const built = buildMcpPayload()
    if ('error' in built) {
      setState({ status: 'edit', customError: built.error })
      return
    }
    setTestingMcp(true)
    setState({ status: 'edit' })
    const outcome = await mcpCommands.testConnector(built.id, built.options)
    if (!alive.current) return
    setTestingMcp(false)
    if (!outcome.ok) {
      setState({ status: 'edit', customError: t(outcome.key) })
      return
    }
    const val = outcome.value
    if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
      setMcpTestStatus(t('connect.mcpTestedOk', { n: val.tools.length }))
    } else {
      const rawErr = typeof val === 'object' && val !== null && 'error' in val && typeof val.error === 'string'
        ? val.error
        : undefined
      setState({ status: 'edit', customError: plainErrorSentence(t, rawErr, 'fail.unreachable') })
    }
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    if (isColab) {
      if (commands === undefined || missing) return
      setState({ status: 'working' })
      const submitted: AuthValues = colabPage === undefined ? {} : { flow: colabPage.flow, code: colabCode.trim() }
      const answer = existing === undefined
        ? await commands.connect({ app: app.id, method: app.auth[0]?.id ?? 'google', values: submitted, access })
        : await commands.check(existing.id, submitted)
      if (!alive.current) return
      setColabCode('')
      if (answer.ok) { finish(answer.value.account); return }
      const [, signInFlow, url] = COLAB_SIGN_IN.exec(answer.message) ?? []
      if (signInFlow !== undefined && url !== undefined) {
        setColabPage({ flow: signInFlow, url })
        setState({ status: 'edit' })
        return
      }
      setColabPage(undefined)
      setState({ status: 'edit', failure: answer })
      return
    }
    if (way === undefined || missing) return
    if (way.kind === 'mcp') {
      if (mcpCommands === undefined) return
      const built = buildMcpPayload()
      if ('error' in built) {
        setState({ status: 'edit', customError: built.error })
        return
      }
      setState({ status: 'working' })
      const outcome = await mcpCommands.install(built.id, built.options)
      if (!alive.current) return
      if (outcome.ok) finish(productName)
      else setState({ status: 'edit', customError: plainErrorSentence(t, t(outcome.key)) })
      return
    }
    if (app === undefined || commands === undefined) return
    setState({ status: 'working' })

    let submitValues: AuthValues = values
    // Ensure every field declared on local methods is present in `values` so mode detection is unambiguous.
    if (isLocalDbMethod) {
      const padded: Record<string, string> = { ...submitValues }
      for (const f of way.method.fields) {
        if (padded[f.key] === undefined) padded[f.key] = ''
      }
      submitValues = padded
    }

    const effectiveUrl = isLocalDbMethod ? defaultAddressForMethod(app, way.method.id) : baseUrl.trim()
    const input = {
      app: app.id,
      method: way.method.id,
      values: submitValues,
      access,
      ...(typedAddress && effectiveUrl !== '' ? { baseUrl: effectiveUrl } : {}),
    }
    if (way.method.kind === 'oauth2') {
      const started = await commands.signInBegin(input)
      if (!alive.current) {
        if (started.ok) void commands.signInCancel(started.value.flow)
        return
      }
      if (!started.ok) { setState({ status: 'edit', failure: started }); return }
      flow.current = started.value.flow
      setState({
        status: 'waiting', flow: started.value.flow, url: started.value.url,
        ...(started.value.kind === 'device' ? { code: started.value.code } : {}),
      })
      return
    }
    await completeNativeConnect(submitValues)
  }

  const failure = state.status === 'edit' ? state.failure : undefined
  const customError = state.status === 'edit' ? state.customError : undefined
  const at = failure === undefined ? undefined : failureField(failure)
  const fieldsShown = isColab
    ? []
    : (nativeMethod?.fields ?? []).filter(
      field => !(automaticDesktop && ['desktopPreview', 'localQqAccount'].includes(field.key))
        && !(isWechatAuto && field.key === 'account' && wechatReadyAccounts.length > 0)
        && !(isQqLocalBridge && field.key === 'localQqAccount'),
    )
  const secretField = fieldsShown.find(field => field.kind === 'secret')?.key ?? fieldsShown[0]?.key
  const errorUnder = (place: string): ReactNode => {
    if (failure === undefined) return null
    const here = place === 'address' ? at === 'address' && showAddressField : at === 'secret' && place === secretField
    return here ? <span className={css.fieldError} role="alert">{failureText(t, failure)}</span> : null
  }
  const general = (failure !== undefined && !(at === 'address' && showAddressField) && !(at === 'secret' && secretField !== undefined))
    || customError !== undefined
  const helpUrl = nativeMethod?.helpPath === undefined ? undefined : helpAddress(baseUrl, nativeMethod.helpPath)
  const title = existing === undefined ? t('connect.title', { name: productName }) : t('connect.again', { name: productName })
  // The choices: the recommended way first; QQ groups its other ways under one heading.
  const wayChoices = (group: typeof ways): ReactNode => group.map((item) => {
    const hint = app === undefined ? undefined : WAY_HINTS[`${app.id}:${item.id}`]
    return (
      <label key={item.id} className={css.candidateRow} data-selected={way?.id === item.id ? 'true' : undefined}>
        <input type="radio" name="connect-method" checked={way?.id === item.id} disabled={busy} onChange={() => { selectWay(item.id) }} />
        <span className={css.lineText}>
          <span className={css.lineName}>{item.label}</span>
          {hint !== undefined && <span className={css.help}>{t(hint)}</span>}
        </span>
      </label>
    )
  })
  const grouped = app?.id === 'qq' && ways.length > 2
  const primaryLabel = state.status === 'working'
    ? t('connect.checking')
    : isColab ? t(colabPage === undefined ? 'connect.colabAction' : 'connect.colabFinish') : t('connect')

  return (
    <Dialog
      soft
      title={title}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={() => { void submit() }}
      head={(
        <div className={css.dialogHead}>
          <BrandAppMark name={productName} mark={mark} />
          <div>
            <h2 className={css.blockTitle}>{title}</h2>
            <div className={css.meta}>
              {isWechatAuto
                ? t('connect.wechatAutoMode')
                : isQqAuto
                  ? t('connect.qqAutoMode')
                  : isLocalDbMethod
                    ? t('connect.localMode')
                    : showAddressField || (!isColab && way?.kind === 'mcp')
                      ? t('connect.direct')
                      : t('connect.directVendor', { name: productName })}
            </div>
          </div>
        </div>
      )}
      footer={state.status === 'done'
        ? <Button variant="primary" onClick={onClose}>{t('connect.done')}</Button>
        : (
          <>
            <span className={css.footNote}>{t('connect.asks')}</span>
            {!isColab && way?.kind === 'mcp' && mcpCommands !== undefined && (
              <Button variant="secondary" loading={testingMcp} disabled={mcpTarget.trim() === '' || busy} onClick={() => { void runMcpTest() }}>
                {testingMcp ? t('testingConnection') : t('testConnection')}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button variant="primary" loading={state.status === 'working'} disabled={missing || busy} onClick={() => { void submit() }}>
              {primaryLabel}
            </Button>
          </>
        )}
    >
      {state.status === 'done' ? (
        <div className={css.notice} data-tone={state.notice ? 'warning' : 'success'} role="status">
          {!state.notice && <CircleCheck size={16} aria-hidden="true" />}
          <span>{state.notice ? t(state.notice)
            : state.account === '' ? t('connect.connected') : t('connect.connectedAs', { account: state.account })}</span>
        </div>
      ) : (
        <div className={css.form}>
          {isColab ? (
            <>
              <div className={css.colabCard}>
                <p>{t('connect.colabIntro')}</p>
                <p className={css.help}>{t('connect.colabPrivacy')}</p>
              </div>
              {state.status === 'working' && <span className={css.help} role="status">{t('connect.colabPreparing')}</span>}
              {colabPage !== undefined && (
                <div className={css.field}>
                  <a className={css.link} href={safeWebUrl(colabPage.url)} target="_blank" rel="noopener noreferrer">{t('connect.colabPage')}</a>
                  <label className={css.label} htmlFor="connect-colab-code">{t('connect.colabCode')}</label>
                  <Input
                    id="connect-colab-code"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                    value={colabCode}
                    onChange={(event) => { setColabCode(event.target.value) }}
                  />
                  <span className={css.help}>{t('connect.colabCodeHelp')}</span>
                </div>
              )}
              {existing === undefined && (
                <div className={css.field}>
                  <span className={css.label}>{t('connect.who')}</span>
                  <SegmentedControl
                    id="connect-access"
                    label={t('connect.who')}
                    value={access}
                    onChange={setAccess}
                    options={[{ value: 'member', label: t('access.member') }, { value: 'space', label: t('access.space') }]}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              {ways.length > 1 && existing === undefined && (
                <div className={css.field} role="radiogroup" aria-label={t('connect.method')}>
                  <span className={css.label}>{t('connect.method')}</span>
                  <div className={css.candidateList}>{wayChoices(grouped ? ways.slice(0, 1) : ways)}</div>
                  {grouped && (
                    <>
                      <span className={css.help}>{t('connect.otherWays')}</span>
                      <div className={css.candidateList}>{wayChoices(ways.slice(1))}</div>
                    </>
                  )}
                </div>
              )}

              {way?.kind === 'native' && (
                <>
                  {automaticDesktop && <span className={css.help}>{t('connect.desktopPreview')}</span>}
                  {isWechatAuto && existing === undefined && wechatReadyAccounts.length > 0 && (
                    <div className={css.field}>
                      <span className={css.label}>{t('connect.wechatCandidates')}</span>
                      <div className={css.candidateList} role="radiogroup" aria-label={t('connect.wechatCandidates')}>
                        {wechatReadyAccounts.map((acct) => {
                          const checked = (values['account'] ?? wechatReadyAccounts[0]) === acct
                          return (
                            <label key={acct} className={css.candidateRow} data-selected={checked ? 'true' : undefined}>
                              <input
                                type="radio"
                                name="wechat-auto-account"
                                checked={checked}
                                disabled={busy}
                                onChange={() => { setValues(current => ({ ...current, account: acct })) }}
                              />
                              <span className={css.lineText}>{acct}</span>
                              <Tag tone="success">{t('connect.wechatAutoReady')}</Tag>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {app?.id === 'qq' && nativeMethod?.id === 'onebot' && existing === undefined && (
                    <div className={css.guidedBox} role="note">
                      <span className={css.lineText}>{t('connect.qqNapcatGuide')}</span>
                    </div>
                  )}

                  {isQqAuto && existing === undefined && (
                    qqReadyAccounts.length > 0 ? (
                      <div className={css.field}>
                        <span className={css.label}>{t('connect.qqCandidates')}</span>
                        <div className={css.candidateList} role="radiogroup" aria-label={t('connect.qqCandidates')}>
                          {qqReadyAccounts.map((acct) => {
                            const checked = (values['localQqAccount'] ?? qqReadyAccounts[0]) === acct
                            return (
                              <label key={acct} className={css.candidateRow} data-selected={checked ? 'true' : undefined}>
                                <input
                                  type="radio"
                                  name="qq-auto-account"
                                  checked={checked}
                                  disabled={busy}
                                  onChange={() => { setValues(current => ({ ...current, localQqAccount: acct })) }}
                                />
                                <span className={css.lineText}>{acct}</span>
                                <Tag tone="success">{t('connect.wechatAutoReady')}</Tag>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className={css.qrBox} role="status">
                        <Tag tone="success">{t('connect.qqSilentReady')}</Tag>
                      </div>
                    )
                  )}

                  {isQqLocalBridge && !isQqAuto && existing === undefined && (
                    (qqSilent !== undefined && (qqSilent.online || qqSilent.bridgeActive || qqSilent.qrPngBase64 !== undefined
                      || qqSilent.providerState === 'stopped' || qqSilent.providerState === 'exited'))
                      || localReadyMeta['liveSync'] === 'active-bridge'
                      || localReadyMeta['liveSync'] === 'active-onebot'
                      || localReadyMeta['liveSync'] === 'bridge-ready-to-start'
                      || localReadyMeta['liveSync'] === 'stock-qq-conflict'
                      || localReadyMeta['liveSync'] === 'bridge-waiting-login'
                      ? (
                        <div className={css.qrBox} role="status">
                          {(qqSilent?.online || qqSilent?.bridgeActive || localReadyMeta['liveSync'] !== undefined) && (
                            <Tag tone="success">{t('connect.qqSilentReady')}</Tag>
                          )}
                          {localReadyMeta['liveSync'] === 'stock-qq-conflict' && (
                            <span className={css.help}>{t('connect.qqConflictInlineHint')}</span>
                          )}
                          {qqSilent?.qrPngBase64 !== undefined && (
                            <img
                              className={css.qrImg}
                              src={`data:image/png;base64,${qqSilent.qrPngBase64}`}
                              alt={t('connect.qqQrAlt')}
                              width={180}
                              height={180}
                            />
                          )}
                          <div className={css.guidedActions}>
                            {(qqSilent?.providerState === 'stopped' || qqSilent?.providerState === 'exited') && localWechat?.qqAction !== undefined && (
                              <Button size="xs" variant="primary" loading={qqActionBusy} disabled={busy || qqActionBusy} onClick={() => { void triggerQqSilentAction('start') }}>
                                {t('connect.qqStartSilentProvider')}
                              </Button>
                            )}
                            {qqSilent?.qrPngBase64 !== undefined && localWechat?.qqAction !== undefined && (
                              <Button size="xs" variant="secondary" loading={qqActionBusy} disabled={busy || qqActionBusy} onClick={() => { void triggerQqSilentAction('login') }}>
                                {t('connect.qqRefreshQr')}
                              </Button>
                            )}
                          </div>
                        </div>
                      )
                      : (
                        <div className={css.notice} role="status">
                          <span className={css.lineText}>{t('connect.qqLocalNeeds')}</span>
                          {onEnableLocalMessages !== undefined && qqSilent?.runtime === 'disabled' && (
                            <Button size="xs" variant="primary" disabled={busy} onClick={() => { void onEnableLocalMessages() }}>
                              {t('connect.wechatEnableService')}
                            </Button>
                          )}
                        </div>
                      )
                  )}

                  {showAddressField && (
                    <label className={css.field}>
                      <span className={css.label}>{app.server.kind === 'editable' ? t('connect.addressOptional') : t('connect.address')}</span>
                      <Input
                        data-autofocus=""
                        value={baseUrl}
                        inputMode="url"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={app.server.placeholder ?? app.server.url}
                        disabled={busy || existing !== undefined}
                        onChange={(event) => { setBaseUrl(event.target.value) }}
                      />
                      {errorUnder('address')}
                    </label>
                  )}
                  {fieldsShown.map(field => (
                    <div key={field.key} className={css.field}>
                      <label className={css.label} htmlFor={`connect-${field.key}`}>{local(field.label, zh)}</label>
                      <div className={css.secret}>
                        <Input
                          id={`connect-${field.key}`}
                          type={field.kind === 'secret' && !shown.has(field.key) ? 'password' : 'text'}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={field.placeholder?.startsWith(READY_MARKER_PREFIX) ? undefined : field.placeholder}
                          disabled={busy}
                          value={values[field.key] ?? ''}
                          onChange={(event) => {
                            const { value } = event.target
                            setValues(current => ({ ...current, [field.key]: value }))
                          }}
                        />
                        {field.kind === 'secret' && (
                          <IconButton
                            icon={shown.has(field.key) ? EyeOff : Eye}
                            label={t(shown.has(field.key) ? 'connect.hide' : 'connect.show', { name: local(field.label, zh) })}
                            pressed={shown.has(field.key)}
                            onClick={() => {
                              setShown((current) => {
                                const next = new Set(current)
                                if (!next.delete(field.key)) next.add(field.key)
                                return next
                              })
                            }}
                          />
                        )}
                      </div>
                      {errorUnder(field.key)}
                    </div>
                  ))}
                  {nativeMethod !== undefined && (nativeMethod.help !== undefined || nativeMethod.helpPath !== undefined
                    || (nativeMethod.scopes?.length ?? 0) > 0) && (
                    <div className={css.help}>
                      {nativeMethod.help === undefined ? null : local(nativeMethod.help, zh)}
                      {(nativeMethod.scopes?.length ?? 0) > 0 && <> {t('connect.scopes', { scopes: (nativeMethod.scopes ?? []).join(', ') })}</>}
                      {helpUrl !== undefined && <> <a className={css.link} href={helpUrl} target="_blank" rel="noreferrer">{t('connect.openPage')}</a></>}
                    </div>
                  )}
                  {existing === undefined && app?.family === 'messages' && autoSendOps.length > 0 && (!isLocalDbMethod || isWechatAuto || isQqAuto) && (
                    <div className={css.line}>
                      <div className={css.lineText}>
                        <div className={css.lineName}>{t('connect.autoSend')}</div>
                        <div className={css.meta}>{t('connect.autoSendDesc')}</div>
                      </div>
                      <Switch
                        label={t('connect.autoSend')}
                        checked={autoSend}
                        disabled={busy}
                        onChange={setAutoSend}
                      />
                    </div>
                  )}
                  {existing === undefined && (
                    <div className={css.field}>
                      <span className={css.label}>{t('connect.who')}</span>
                      <SegmentedControl
                        id="connect-access"
                        label={t('connect.who')}
                        value={access}
                        onChange={setAccess}
                        options={[{ value: 'member', label: t('access.member') }, { value: 'space', label: t('access.space') }]}
                      />
                    </div>
                  )}
                </>
              )}

              {way?.kind === 'mcp' && (
                <>
                  <label className={css.field}>
                    <span className={css.label}>{way.auth === 'local' ? t('connectorCommand') : t('connectorUrl')}</span>
                    <Input
                      data-autofocus=""
                      value={mcpTarget}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={way.auth === 'local' ? t('connectorCommandPlaceholder') : t('connectorUrlPlaceholder')}
                      disabled={busy}
                      onChange={(event) => { setMcpTarget(event.target.value); setMcpTestStatus(null) }}
                    />
                  </label>
                  {way.auth === 'apikey' && (
                    <div className={css.field}>
                      <label className={css.label} htmlFor="connect-mcp-token">{t('connectorApiKey')}</label>
                      <div className={css.secret}>
                        <Input
                          id="connect-mcp-token"
                          type={shown.has('mcpToken') ? 'text' : 'password'}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={mcpTemplate?.headerPlaceholder ?? t('connectorHeaderValuePlaceholder')}
                          disabled={busy}
                          value={mcpToken}
                          onChange={(event) => { setMcpToken(event.target.value); setMcpTestStatus(null) }}
                        />
                        <IconButton
                          icon={shown.has('mcpToken') ? EyeOff : Eye}
                          label={t(shown.has('mcpToken') ? 'connect.hide' : 'connect.show', { name: t('connectorApiKey') })}
                          pressed={shown.has('mcpToken')}
                          onClick={() => {
                            setShown((current) => {
                              const next = new Set(current)
                              if (!next.delete('mcpToken')) next.add('mcpToken')
                              return next
                            })
                          }}
                        />
                      </div>
                    </div>
                  )}
                  {way.auth === 'local' && mcpTemplate?.envHint !== undefined && (
                    <label className={css.field}>
                      <span className={css.label}>{t('envVarsLabel')}</span>
                      <Input
                        value={mcpEnvText}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={`${mcpTemplate.envHint.split(',')[0]?.trim() ?? 'API_KEY'}=...`}
                        disabled={busy}
                        onChange={(event) => { setMcpEnvText(event.target.value) }}
                      />
                      <span className={css.help}>{t('connectorEnvHint', { vars: mcpTemplate.envHint })}</span>
                    </label>
                  )}
                  {mcpTestStatus !== null && (
                    <div className={css.notice} data-tone="success" role="status">
                      <CircleCheck size={16} aria-hidden="true" />
                      <span>{mcpTestStatus}</span>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {state.status === 'waiting' && (() => {
            const signInUrl = safeWebUrl(state.url)
            return (
              <div className={css.field} role="status">
                <span className={css.label}>{t('connect.waiting')}</span>
                {state.code !== undefined && <><span className={css.help}>{t('connect.typeCode')}</span><span className={css.userCode}>{state.code}</span></>}
                {signInUrl !== undefined && (
                  <a className={css.link} href={signInUrl} target="_blank" rel="noopener noreferrer">{t('connect.openSignIn')}</a>
                )}
              </div>
            )
          })()}
          {general && <ErrorBar onDismiss={() => { setState({ status: 'edit' }) }}>{customError ?? (failure === undefined ? '' : failureText(t, failure))}</ErrorBar>}
        </div>
      )}
    </Dialog>
  )
}
