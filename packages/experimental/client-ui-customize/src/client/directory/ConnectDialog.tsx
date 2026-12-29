/**
 * Unified connect dialog for every app, regardless of how it connects (local desktop database, WeChat Hook / OneBot
 * bridge, local QQ bridge with inline QR sign-in, access token, bot credentials, OAuth 2.0, Google Colab,
 * remote MCP server, or local MCP program).
 * Multiple connection ways appear inside one scrollable SegmentedControl, with the recommended way first.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, Eye, EyeOff, RefreshCw } from 'lucide-react'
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
import { local } from './model.ts'
import type { AppsCommands, AppsFailure } from './source.ts'
import css from './directory.module.css'

/** Time between two questions about a sign-in in the browser. */
export const SIGN_IN_POLL_MS = 2000

/** The Host's answer that carries Google's sign-in page of the official Colab tool. */
const COLAB_SIGN_IN = /^\[ORSUS_COLAB_SIGN_IN\] flow=(\S+) url=(https:\/\/accounts\.google\.com\/\S+)$/

/** One discovered local desktop WeChat account returned by `remote.messages.wechatDiscover`. */
export interface LocalWechatCandidate {
  readonly id: string
  readonly label: string
}

/** Setup state returned by local WeChat account discovery / connection. */
export type LocalWechatSetupState =
  | { readonly status: 'ready'; readonly candidates: readonly LocalWechatCandidate[]; readonly connected?: string }
  | { readonly status: 'unavailable'; readonly reason: string }

/** Status of Orsus's built-in silent background NTQQ capture / managed provider. */
export interface LocalQqSilentStatus {
  readonly runtime: 'ready' | 'disabled' | 'unavailable'
  readonly online: boolean
  readonly bridgeActive?: boolean | undefined
  readonly providerState?: string | undefined
  readonly account?: string | undefined
  readonly qrPngBase64?: string | undefined
}

/** Client bridge to `remote.messages` silent WeChat WCDB4 discovery, storage authorization, and silent local NTQQ. */
export interface LocalWechatClient {
  discover(signal: AbortSignal): Promise<LocalWechatSetupState>
  connect(candidateId: string, signal: AbortSignal): Promise<LocalWechatSetupState>
  /** Request OS Keychain / storage authorization for local WCDB4 reading without leaving the dialog. */
  authorizeStorage?(signal: AbortSignal): Promise<boolean>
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
  /** Open the local message settings (reading and export of WeChat and QQ); absent where they are not installed. */
  readonly onMessageSettings?: (() => void) | undefined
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
  | { readonly status: 'done'; readonly account: string }

type ConnectionWay =
  | { readonly kind: 'native'; readonly id: string; readonly label: string; readonly method: AppView['auth'][number] }
  | { readonly kind: 'mcp'; readonly id: string; readonly label: string; readonly auth: 'oauth' | 'apikey' | 'local' }

type DiscoveryState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'activating' }
  | { readonly phase: 'ready'; readonly candidates: readonly LocalWechatCandidate[]; readonly connected?: string }
  | { readonly phase: 'unavailable'; readonly reason: string }

const AUTO_POLL_WECHAT_REASONS = new Set([
  'provider-disabled',
  'permission-required',
  'no-local-account',
  'needs-supported-authorization',
  'configured-not-connected',
])

const WECHAT_DISCOVER_POLL_MS = 2500

const MACOS_FDA_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

const READY_MARKER_PREFIX = 'orsus-ready:'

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

const LOCAL_DB_METHODS = new Set(['local-db', 'local-qq'])

/** One plain line under a WeChat or QQ way of signing in, keyed by app and way. */
const WAY_HINTS: Readonly<Record<string, DirectoryKey>> = {
  'wechat:native:local-db': 'connect.way.wechatLocal',
  'wechat:native:hook': 'connect.way.wechatHook',
  'wechat:native:token': 'connect.way.wechatOfficial',
  'qq:native:bot': 'connect.way.qqBot',
  'qq:native:local-qq': 'connect.way.qqLocal',
  'qq:native:onebot': 'connect.way.qqOnebot',
}

function defaultAddressForMethod(app: AppView | undefined, methodId: string | undefined): string {
  if (app === undefined) return ''
  if (app.id === 'wechat') {
    if (methodId === 'local-db') return 'https://local.wechat.orsus'
    if (methodId === 'hook') return 'http://127.0.0.1:30001'
    if (methodId === 'token') return 'https://api.weixin.qq.com/cgi-bin'
  }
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

function wechatUnavailableText(t: CustomizeT, reason: string): string {
  if (reason === 'native-runtime-missing') return t('connect.wechatUnavailable.native-runtime-missing')
  if (reason === 'no-local-account') return t('connect.wechatUnavailable.no-local-account')
  if (reason === 'permission-required') return t('connect.wechatUnavailable.permission-required')
  if (reason === 'needs-supported-authorization') return t('connect.wechatUnavailable.needs-supported-authorization')
  if (reason === 'provider-disabled') return t('connect.wechatUnavailable.provider-disabled')
  if (reason === 'unsupported-host') return t('connect.wechatUnavailable.native-runtime-missing')
  return t('connect.wechatUnavailable.generic')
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
  t, app, mcpTemplate, fallbackName, fallbackMcpId, mark, commands, mcpCommands, localWechat, onMessageSettings,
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

  // Local WeChat database candidate discovery (`remote.messages.wechatDiscover`).
  const [discovery, setDiscovery] = useState<DiscoveryState>({ phase: 'idle' })
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('')
  const [discoverSeq, setDiscoverSeq] = useState(0)
  const [authorizingLocal, setAuthorizingLocal] = useState(false)
  const autoEnableTried = useRef(false)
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

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (flow.current !== undefined && commands !== undefined) void commands.signInCancel(flow.current)
    }
  }, [commands])

  const nativeMethod = way?.kind === 'native' ? way.method : undefined
  const isLocalDbMethod = nativeMethod !== undefined && LOCAL_DB_METHODS.has(nativeMethod.id)
  const isWechatLocalDb = app?.id === 'wechat' && nativeMethod?.id === 'local-db'
  const isQqLocalBridge = app?.id === 'qq' && nativeMethod?.id === 'local-qq'
  const localReadyMeta = useMemo(
    () => parseReadyPlaceholderMeta(
      nativeMethod?.fields.find(f => f.key === (isWechatLocalDb ? 'localAccount' : 'localQqAccount'))?.placeholder,
    ),
    [isWechatLocalDb, nativeMethod],
  )

  const applyWechatReady = (result: Extract<LocalWechatSetupState, { readonly status: 'ready' }>): void => {
    setDiscovery({ phase: 'ready', candidates: result.candidates, ...(result.connected === undefined ? {} : { connected: result.connected }) })
    const initial = result.candidates.find(c => c.id === result.connected) ?? result.candidates[0]
    if (initial !== undefined) {
      setSelectedCandidateId(initial.id)
      setValues(current => ({ ...current, localAccount: initial.label }))
    }
  }

  useEffect(() => {
    if (!isWechatLocalDb || localWechat === undefined || existing !== undefined) return
    const controller = new AbortController()
    const cancelled = (): boolean => controller.signal.aborted || !alive.current
    setDiscovery({ phase: 'loading' })
    void localWechat.discover(controller.signal).then(async (result) => {
      if (cancelled()) return
      if (result.status === 'ready') {
        applyWechatReady(result)
        return
      }
      const enableLocal = onEnableLocalMessagesRef.current
      if (result.reason === 'provider-disabled' && enableLocal !== undefined && !autoEnableTried.current) {
        autoEnableTried.current = true
        setDiscovery({ phase: 'activating' })
        const enabled = await enableLocal().catch(() => false)
        if (cancelled()) return
        if (enabled) {
          setDiscoverSeq(n => n + 1)
          return
        }
      }
      setDiscovery({ phase: 'unavailable', reason: result.reason })
    }, () => {
      if (cancelled()) return
      setDiscovery({ phase: 'unavailable', reason: 'provider-disabled' })
    })
    return () => { controller.abort() }
  }, [discoverSeq, existing, isWechatLocalDb, localWechat])

  // Silently re-check WeChat 4.2 WCDB4 readiness while waiting for macOS TCC Full Disk Access, login, or Keychain auth.
  useEffect(() => {
    if (!isWechatLocalDb || localWechat === undefined || existing !== undefined) return
    if (discovery.phase !== 'unavailable' || !AUTO_POLL_WECHAT_REASONS.has(discovery.reason)) return
    let active = true
    let inFlight = false
    const controller = new AbortController()
    const probeSilently = (): void => {
      if (!active || inFlight) return
      inFlight = true
      void localWechat.discover(controller.signal).then((result) => {
        if (!active || controller.signal.aborted || !alive.current) return
        if (result.status === 'ready') {
          applyWechatReady(result)
        } else if (result.reason !== discovery.reason) {
          setDiscovery({ phase: 'unavailable', reason: result.reason })
        }
      }, () => undefined).finally(() => { inFlight = false })
    }
    const timer = setInterval(probeSilently, WECHAT_DISCOVER_POLL_MS)
    const onFocus = (): void => { probeSilently() }
    const onVisible = (): void => { if (document.visibilityState === 'visible') probeSilently() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      controller.abort()
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [discovery, existing, isWechatLocalDb, localWechat])

  // Inspect built-in silent local NTQQ bridge/provider status and auto-enable local messages when turned off.
  useEffect(() => {
    if (!isQqLocalBridge || localWechat === undefined || existing !== undefined) return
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

  const triggerEnableLocalMessages = async (): Promise<void> => {
    if (onEnableLocalMessages === undefined || busy) return
    setDiscovery({ phase: 'activating' })
    await onEnableLocalMessages().catch(() => false)
    if (!alive.current) return
    setDiscoverSeq(n => n + 1)
  }

  const triggerAuthorizeStorage = async (): Promise<void> => {
    if (localWechat?.authorizeStorage === undefined || busy || authorizingLocal) return
    setAuthorizingLocal(true)
    const controller = new AbortController()
    try {
      await localWechat.authorizeStorage(controller.signal)
    } catch (_err) {
      // Errors surface through the subsequent discovery result.
    } finally {
      if (alive.current) {
        setAuthorizingLocal(false)
        setDiscoverSeq(n => n + 1)
      }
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

  const finish = (accountName: string): void => {
    flow.current = undefined
    setValues({})
    setMcpToken('')
    setMcpEnvText('')
    setState({ status: 'done', account: accountName })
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

  // A local WeChat connection needs an account that was actually found on this computer.
  const noLocalAccount = isWechatLocalDb && existing === undefined && discovery.phase !== 'ready'
  const missing = isColab
    ? commands === undefined || (colabPage !== undefined && colabCode.trim() === '')
    : way === undefined || noLocalAccount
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
    // For local desktop WeChat DB, authorize/activate the selected discovered account via `remote.messages.wechatConnect` first.
    if (isWechatLocalDb && existing === undefined && localWechat !== undefined && discovery.phase === 'ready') {
      const chosen = discovery.candidates.find(c => c.id === selectedCandidateId) ?? discovery.candidates[0]
      if (chosen !== undefined) {
        const controller = new AbortController()
        try {
          const bound = await localWechat.connect(chosen.id, controller.signal)
          if (!alive.current) return
          if (bound.status !== 'ready') {
            setState({ status: 'edit', customError: wechatUnavailableText(t, bound.reason) })
            return
          }
          submitValues = { ...submitValues, localAccount: chosen.label }
        } catch (error: unknown) {
          if (!alive.current) return
          const msg = error instanceof Error ? error.message : undefined
          setState({ status: 'edit', customError: plainErrorSentence(t, msg, 'fail.unreachable') })
          return
        }
      }
    }

    // Ensure every field declared on local-db/local-qq methods is present in `values` so mode detection is unambiguous.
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
    const answer = existing === undefined ? await commands.connect(input) : await commands.check(existing.id, submitValues)
    if (!alive.current) return
    if (answer.ok) {
      if (existing === undefined && app.family === 'messages') {
        const patch: { watch?: boolean; rules?: Record<string, OperationRule> } = {}
        if (app.polls) patch.watch = true
        if (autoSend && autoSendOps.length > 0) {
          patch.rules = Object.fromEntries(autoSendOps.map(op => [op.id, 'allow' as const]))
        }
        if (patch.watch !== undefined || patch.rules !== undefined) {
          // Best-effort live watch / auto-send activation right after connection succeeds.
          const closed = (): boolean => !alive.current
          await commands.update(answer.value.id, patch)
          if (closed()) return
        }
      }
      finish(answer.value.account)
    } else {
      setState({ status: 'edit', failure: answer })
    }
  }

  const failure = state.status === 'edit' ? state.failure : undefined
  const customError = state.status === 'edit' ? state.customError : undefined
  const at = failure === undefined ? undefined : failureField(failure)
  const fieldsShown = isColab
    ? []
    : (nativeMethod?.fields ?? []).filter(
      field => !(isWechatLocalDb && field.key === 'localAccount') && !(isQqLocalBridge && field.key === 'localQqAccount'),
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
  const hasWechatHookFallback = app?.id === 'wechat' && ways.some(w => w.id === 'native:hook')
  const settingsButton = onMessageSettings === undefined ? null : (
    <Button size="xs" variant="secondary" onClick={onMessageSettings}>{t('connect.messageSettings')}</Button>
  )
  const rescanButton = (
    <Button size="xs" variant="ghost" icon={<RefreshCw size={12} />} disabled={busy} onClick={() => { setDiscoverSeq(n => n + 1) }}>
      {t('connect.wechatRecheck')}
    </Button>
  )
  // Guided actions when local WeChat WCDB4 reading needs activation, macOS Full Disk Access, or Keychain authorization.
  const unavailableAction = (reason: string): ReactNode => {
    if (reason === 'provider-disabled') {
      return (
        <div className={css.guidedActions}>
          {onEnableLocalMessages !== undefined && (
            <Button size="xs" variant="primary" disabled={busy} onClick={() => { void triggerEnableLocalMessages() }}>
              {t('connect.wechatEnableService')}
            </Button>
          )}
          {settingsButton}
        </div>
      )
    }
    if (reason === 'permission-required') {
      return (
        <div className={css.guidedActions}>
          <a className={css.link} href={MACOS_FDA_SETTINGS_URL}>{t('connect.wechatOpenFda')}</a>
          {rescanButton}
        </div>
      )
    }
    if (reason === 'needs-supported-authorization' || reason === 'configured-not-connected') {
      return (
        <div className={css.guidedActions}>
          {localWechat?.authorizeStorage !== undefined && (
            <Button size="xs" variant="primary" loading={authorizingLocal} disabled={busy || authorizingLocal} onClick={() => { void triggerAuthorizeStorage() }}>
              {t('connect.wechatAuthorizeKeychain')}
            </Button>
          )}
          {settingsButton}
          {rescanButton}
        </div>
      )
    }
    if (reason === 'no-local-account') return rescanButton
    return (
      <div className={css.guidedActions}>
        {hasWechatHookFallback && (
          <Button size="xs" variant="secondary" onClick={() => { selectWay('native:hook') }}>{t('connect.wechatSwitchHook')}</Button>
        )}
        {settingsButton}
      </div>
    )
  }
  // The choices: the recommended way first; WeChat and QQ group their other ways under one heading.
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
  const grouped = (app?.id === 'wechat' || app?.id === 'qq') && ways.length > 2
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
              {isLocalDbMethod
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
        <div className={css.notice} data-tone="success" role="status">
          <CircleCheck size={16} aria-hidden="true" />
          <span>{state.account === '' ? t('connect.connected') : t('connect.connectedAs', { account: state.account })}</span>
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
                  {isWechatLocalDb && localWechat !== undefined && existing === undefined && (
                    <div className={css.field}>
                      <div className={css.candidateHead}>
                        <span className={css.label}>{t('connect.wechatCandidates')}</span>
                        {discovery.phase === 'ready' && rescanButton}
                      </div>
                      {(discovery.phase === 'loading' || discovery.phase === 'activating') && (
                        <span className={css.help} role="status">
                          {discovery.phase === 'activating' ? t('connect.wechatActivating') : t('connect.wechatDiscovering')}
                        </span>
                      )}
                      {discovery.phase === 'ready' && discovery.candidates.length > 0 && (
                        <>
                          <div className={css.candidateList} role="radiogroup" aria-label={t('connect.wechatCandidates')}>
                            {discovery.candidates.map((cand) => {
                              const checked = selectedCandidateId === cand.id
                              return (
                                <label key={cand.id} className={css.candidateRow} data-selected={checked ? 'true' : undefined}>
                                  <input
                                    type="radio"
                                    name="wechat-local-candidate"
                                    checked={checked}
                                    disabled={busy}
                                    onChange={() => {
                                      setSelectedCandidateId(cand.id)
                                      setValues(current => ({ ...current, localAccount: cand.label }))
                                    }}
                                  />
                                  <span className={css.lineText}>{cand.label}</span>
                                  {discovery.connected === cand.id && <Tag tone="success">{t('connect.wechatConnectedBadge')}</Tag>}
                                </label>
                              )
                            })}
                          </div>
                          {localReadyMeta['liveSync'] === 'fda-needed' && (
                            <div className={css.guidedBox} role="note">
                              <span className={css.help}>
                                {t('connect.wechatFdaInlineHint', { app: localReadyMeta['hostApp'] ?? 'Orsus' })}
                              </span>
                              <div className={css.guidedActions}>
                                <a className={css.link} href={MACOS_FDA_SETTINGS_URL}>{t('connect.wechatOpenFda')}</a>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      {discovery.phase === 'unavailable' && (
                        <div className={css.guidedBox} role="status">
                          <span className={css.lineText}>{wechatUnavailableText(t, discovery.reason)}</span>
                          {discovery.reason === 'permission-required' && (
                            <span className={css.help}>{t('connect.wechatFdaSteps')}</span>
                          )}
                          {(discovery.reason === 'needs-supported-authorization' || discovery.reason === 'configured-not-connected') && (
                            <span className={css.help}>{t('connect.wechatKeychainSteps')}</span>
                          )}
                          {unavailableAction(discovery.reason)}
                          {AUTO_POLL_WECHAT_REASONS.has(discovery.reason) && (
                            <span className={css.help}>{t('connect.wechatAutoPollingHint')}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {app?.id === 'qq' && nativeMethod?.id === 'onebot' && existing === undefined && (
                    <div className={css.guidedBox} role="note">
                      <span className={css.lineText}>{t('connect.qqNapcatGuide')}</span>
                    </div>
                  )}

                  {isQqLocalBridge && existing === undefined && (
                    (qqSilent !== undefined && (qqSilent.online || qqSilent.bridgeActive || qqSilent.qrPngBase64 !== undefined
                      || qqSilent.providerState === 'stopped' || qqSilent.providerState === 'exited'))
                      || localReadyMeta['liveSync'] === 'active-bridge'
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
                            {settingsButton}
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
                          {settingsButton}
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
                          placeholder={field.placeholder}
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
                  {existing === undefined && app?.family === 'messages' && autoSendOps.length > 0 && !isLocalDbMethod && (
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
