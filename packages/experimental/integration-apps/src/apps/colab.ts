/**
 * Google Colab integration: zero-field Google OAuth2 PKCE (stored strictly in Orsus's protected credential vault),
 * live Compute Unit (CCU) balance & hourly burn rate read directly from Google's `/tun/m/ccu-info` source,
 * active runtime inspection, approval-gated GPU/TPU startup naming the accelerator, idle runtime auto-stop,
 * Drive permission checks, and runtime-reclaimed detection.
 * @module @moonweaveai/orsus-experimental-integration-apps/colab
 */

import { defineApp, oauth2, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

/**
 * Official public installed Google OAuth2 client ID used by Apache-2.0 `googlecolab/google-colab-cli`.
 * Stored as a public installed-app identifier (not a user secret); user tokens live solely in Orsus's credential vault.
 */
export const COLAB_PUBLIC_OAUTH_CLIENT_ID = '764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com'

/** Official Google Colab API origin (`googlecolab/google-colab-cli`). */
export const COLAB_API_ORIGIN = 'https://colab.pa.googleapis.com'

/** Supported Colab accelerators (`googlecolab/google-colab-cli`). */
export const COLAB_ACCELERATORS = ['CPU', 'T4', 'L4', 'G4', 'A100', 'H100', 'V5E1', 'V6E1'] as const

/** One supported Colab accelerator kind. */
export type ColabAccelerator = typeof COLAB_ACCELERATORS[number]

/** Tracked active runtime managed by {@link ColabIdleMonitor}. */
export interface TrackedColabRuntime {
  readonly connectionId: string
  readonly endpoint: string
  readonly accelerator: ColabAccelerator
  readonly highRam: boolean
  readonly startedAt: number
  readonly idleTimeoutMinutes: number
  readonly lastActiveAt: number
}

/** Normalized live Compute Units response from `GET /tun/m/ccu-info`. */
export type ColabCcuInfo = {
  readonly balance: number
  readonly consumptionRateHourly: number
  readonly activeAssignmentsCount: number
  readonly eligibleGpus: string
  readonly eligibleTpus: string
  readonly freeQuotaState: string
  readonly summary: string
}

/** Normalized active runtime row from `GET /tun/m/assignments`. */
export type ColabRuntimeRow = {
  readonly endpoint: string
  readonly accelerator: string
  readonly shape: string
  readonly status: string
  readonly startedAt: string
}

const text = (en: string, zh: string): LocalText => ({ en, zh })

const ccuInfoSchema = z.object({
  currentBalance: z.number().optional(),
  paidComputeUnitsBalance: z.number().optional(),
  consumptionRateHourly: z.number().optional(),
  assignmentsCount: z.number().optional(),
  eligibleGpus: z.array(z.string()).optional(),
  eligibleTpus: z.array(z.string()).optional(),
  freeCcuQuotaInfo: z.object({
    remainingTokens: z.union([z.number(), z.string()]).optional(),
    nextRefillTimestampSec: z.union([z.number(), z.string()]).optional(),
  }).optional(),
})

const assignmentSchema = z.object({
  endpoint: z.string().min(1),
  accelerator: z.string().optional(),
  variant: z.string().optional(),
  shape: z.string().optional(),
  runtimeProxyInfo: z.object({
    url: z.string().optional(),
  }).optional(),
  createdAt: z.string().optional(),
})

const assignmentsResponseSchema = z.union([
  z.array(assignmentSchema),
  z.object({ assignments: z.array(assignmentSchema) }),
])

/**
 * Strip Google Colab's leading `)]}'\n` XSSI protection prefix and parse JSON.
 * @param rawText - raw HTTP response body.
 * @returns parsed JSON object/array.
 * @throws {IntegrationError} `INTEGRATION_BAD_ANSWER` when body is not valid JSON.
 */
export function parseColabJson(rawText: string): unknown {
  const cleaned = rawText.replace(/^\)\]\}'\s*/u, '').trim()
  if (cleaned === '') return {}
  try {
    return JSON.parse(cleaned) as unknown
  } catch (error: unknown) {
    throw new IntegrationError('Google Colab returned an unreadable answer.', 'INTEGRATION_BAD_ANSWER', {
      cause: error,
      local: text(
        'Google Colab returned an unexpected answer. Check your connection or sign in again.',
        'Google Colab 返回了无法识别的响应，请检查网络或重新登录。',
      ),
    })
  }
}

interface IdleTimerEntry {
  runtime: TrackedColabRuntime
  timer: ReturnType<typeof setTimeout>
  stop: () => Promise<void>
}

/**
 * Effect-scoped monitor tracking started Google Colab runtimes, automatically stopping idle runtimes after their
 * configured timeout, and detecting runtimes reclaimed early by Google Colab.
 */
export class ColabIdleMonitor {
  private readonly tracked = new Map<string, IdleTimerEntry>()

  /**
   * Track one newly assigned Colab runtime and schedule automatic idle teardown.
   * @param runtime - tracked runtime facts.
   * @param stop - callback that unassigns the runtime on Google Colab.
   */
  track(runtime: TrackedColabRuntime, stop: () => Promise<void>): void {
    const key = `${runtime.connectionId}\0${runtime.endpoint}`
    this.untrack(runtime.connectionId, runtime.endpoint)
    const delayMs = Math.max(50, runtime.idleTimeoutMinutes * 60_000)
    const timer = setTimeout(() => {
      this.tracked.delete(key)
      void stop().catch((_err: unknown) => {
        // Best-effort idle shutdown; Colab itself reclaims disconnected runtimes if network is offline.
      })
    }, delayMs)
    timer.unref()
    this.tracked.set(key, { runtime, timer, stop })
  }

  /**
   * Cancel idle tracking for a stopped or reclaimed runtime.
   * @param connectionId - owning connection ID.
   * @param endpoint - Colab runtime endpoint ID.
   */
  untrack(connectionId: string, endpoint: string): void {
    const key = `${connectionId}\0${endpoint}`
    const existing = this.tracked.get(key)
    if (existing !== undefined) {
      clearTimeout(existing.timer)
      this.tracked.delete(key)
    }
  }

  /**
   * Reconcile tracked runtimes against Colab's live `/tun/m/assignments` list and return any endpoints that Google
   * Colab reclaimed while active.
   * @param connectionId - owning connection ID.
   * @param liveEndpoints - currently live endpoints reported by Google Colab.
   * @returns endpoints that vanished unexpectedly (reclaimed by Colab).
   */
  reconcileLive(connectionId: string, liveEndpoints: readonly string[]): readonly string[] {
    const liveSet = new Set(liveEndpoints)
    const reclaimed: string[] = []
    for (const [key, entry] of this.tracked.entries()) {
      if (entry.runtime.connectionId !== connectionId) continue
      if (!liveSet.has(entry.runtime.endpoint)) {
        clearTimeout(entry.timer)
        this.tracked.delete(key)
        reclaimed.push(entry.runtime.endpoint)
      }
    }
    return reclaimed
  }

  /**
   * List currently tracked runtimes for one connection.
   * @param connectionId - owning connection ID.
   * @returns tracked runtimes.
   */
  list(connectionId: string): readonly TrackedColabRuntime[] {
    const out: TrackedColabRuntime[] = []
    for (const entry of this.tracked.values()) {
      if (entry.runtime.connectionId === connectionId) out.push(entry.runtime)
    }
    return out
  }

  /** Clear every idle timer (called on plugin unload). */
  disposeAll(): void {
    for (const entry of this.tracked.values()) clearTimeout(entry.timer)
    this.tracked.clear()
  }
}

async function fetchCcuInfo(context: AppContext): Promise<{
  readonly info: ColabCcuInfo
  readonly eligibleGpusList: readonly string[]
  readonly eligibleTpusList: readonly string[]
}> {
  const res = await context.http.send({
    method: 'GET',
    path: 'tun/m/ccu-info',
    headers: { 'x-colab-tunnel': 'Google' },
  })
  const parsed = ccuInfoSchema.parse(parseColabJson(res.text()))
  const balance = parsed.currentBalance ?? parsed.paidComputeUnitsBalance ?? 0
  const hourly = parsed.consumptionRateHourly ?? 0
  const count = parsed.assignmentsCount ?? 0
  const gpus = parsed.eligibleGpus ?? []
  const tpus = parsed.eligibleTpus ?? []
  const freeTokens = parsed.freeCcuQuotaInfo?.remainingTokens
  const freeQuotaState = freeTokens !== undefined ? String(freeTokens) : (balance > 0 ? 'paid' : 'limited')
  const rateText = hourly > 0 ? `${hourly.toFixed(2)} CCU/h` : '0 CCU/h'
  return {
    eligibleGpusList: gpus,
    eligibleTpusList: tpus,
    info: {
      balance,
      consumptionRateHourly: hourly,
      activeAssignmentsCount: count,
      eligibleGpus: gpus.join(', ') || 'CPU',
      eligibleTpus: tpus.join(', ') || 'none',
      freeQuotaState,
      summary: `${balance.toFixed(2)} CCU · ${rateText} · ${count} active`,
    },
  }
}

async function fetchAssignments(context: AppContext): Promise<readonly ColabRuntimeRow[]> {
  const res = await context.http.send({
    method: 'GET',
    path: 'tun/m/assignments',
    headers: { 'x-colab-tunnel': 'Google' },
  })
  const parsed = assignmentsResponseSchema.parse(parseColabJson(res.text()))
  const rows = Array.isArray(parsed) ? parsed : parsed.assignments
  return rows.map(row => ({
    endpoint: row.endpoint,
    accelerator: row.accelerator ?? row.variant ?? 'CPU',
    shape: row.shape ?? 'Standard',
    status: 'running',
    startedAt: row.createdAt ?? '',
  }))
}

/**
 * Create the Google Colab {@link AppDefinition} bound to an effect-scoped {@link ColabIdleMonitor}.
 * @param idleMonitor - optional runtime idle monitor (defaults to a fresh instance).
 * @returns Google Colab app definition.
 */
export function createColabApp(idleMonitor: ColabIdleMonitor = new ColabIdleMonitor()): AppDefinition {
  const googleAuth = {
    ...oauth2({
      help: text(
        'Press Connect Colab and sign in with Google in your browser. Tick Google Drive access when asked so notebooks can read and save files. Credentials stay in Orsus\'s protected vault.',
        '点击「连接 Colab」并在浏览器中登录 Google 账号。授权时请勾选 Google Drive 权限以读写笔记本文件；凭据仅保存在 Orsus 受保护凭据库中。',
      ),
      scopes: [
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/colaboratory',
        'https://www.googleapis.com/auth/drive.file',
      ],
      endpoints: {
        authorize: 'https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent',
        token: 'https://oauth2.googleapis.com/token',
        revoke: 'https://oauth2.googleapis.com/revoke',
      },
    }),
    label: text('Google account (One-Click)', 'Google 账号一键登录'),
  }

  const usageOp = operation({
    id: 'usage.read',
    title: text('Compute units and live burn rate', '计算单元与实时每小时消耗'),
    description: 'Read live Google Colab compute unit balance, current hourly CCU consumption rate, and eligible GPUs directly from Colab.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const { info } = await fetchCcuInfo(context)
      return { data: [info] }
    },
  })

  const listRuntimesOp = operation({
    id: 'runtimes.list',
    title: text('Active Colab runtimes', '运行中的 Colab 实例'),
    description: 'List active Google Colab CPU, GPU, and TPU runtimes and detect whether Colab reclaimed a previously started runtime.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const live = await fetchAssignments(context)
      const reclaimed = idleMonitor.reconcileLive(context.connection.id, live.map(r => r.endpoint))
      const rows: ColabRuntimeRow[] = [
        ...live,
        ...reclaimed.map(endpoint => ({
          endpoint,
          accelerator: 'reclaimed',
          shape: 'stopped',
          status: 'reclaimed-by-colab',
          startedAt: '',
        })),
      ]
      return { data: rows }
    },
  })

  const startRuntimeOp = operation({
    id: 'runtimes.start',
    title: text('Start Colab GPU/TPU runtime', '启动 Colab GPU/TPU 运行时'),
    description: 'Start a Google Colab runtime with the named GPU/TPU accelerator. Always requires approval naming the GPU kind and automatically stops when idle.',
    effect: 'write',
    requireApproval: true,
    input: z.strictObject({
      accelerator: z.enum(COLAB_ACCELERATORS).default('T4').describe('Requested accelerator kind (CPU, T4, L4, G4, A100, H100, V5E1, V6E1)'),
      highRam: z.boolean().default(false).describe('Request High-RAM runtime shape'),
      idleTimeoutMinutes: z.number().int().min(1).max(240).default(30).describe('Auto-stop runtime after this many idle minutes'),
    }),
    preview: ({ accelerator, highRam, idleTimeoutMinutes }) =>
      `Google Colab · Start ${accelerator === 'CPU' ? 'CPU' : `${accelerator} GPU/TPU`} runtime`
      + ` (${highRam ? 'High-RAM' : 'Standard RAM'}, auto-stop after ${idleTimeoutMinutes} min idle).`
      + (accelerator === 'CPU' ? '' : ' Uses Colab compute units (CCU).'),
    async run(context, { accelerator, highRam, idleTimeoutMinutes }) {
      const { info, eligibleGpusList, eligibleTpusList } = await fetchCcuInfo(context)
      const isPaidHardware = accelerator !== 'CPU'
      if (isPaidHardware) {
        const eligible = new Set([...eligibleGpusList, ...eligibleTpusList].map(item => item.toUpperCase()))
        if (info.balance <= 0 && !eligible.has(accelerator.toUpperCase())) {
          throw new IntegrationError(
            `[ORSUS_COLAB_NO_CCU] No Colab compute units left to start ${accelerator}.`,
            'INTEGRATION_NOT_ALLOWED',
            {
              local: text(
                `No Colab compute units are left to start a ${accelerator} runtime. Add compute units in Google Colab or choose CPU.`,
                `Colab 计算单元已用尽，无法启动 ${accelerator} 运行时。请在 Google Colab 补充额度或改用 CPU。`,
              ),
            },
          )
        }
      }

      const assigned = await context.http.send({
        method: 'POST',
        path: 'tun/m/assign',
        headers: { 'x-colab-tunnel': 'Google' },
        json: {
          variant: accelerator === 'CPU' ? 'DEFAULT' : (accelerator.startsWith('V') ? 'TPU' : 'GPU'),
          accelerator: accelerator === 'CPU' ? 'NONE' : accelerator,
          shape: highRam ? 'HM' : 'STANDARD',
        },
      })
      const payload = z.object({
        endpoint: z.string().min(1),
        accelerator: z.string().optional(),
      }).parse(parseColabJson(assigned.text()))

      const connId = context.connection.id
      const http = context.http
      idleMonitor.track(
        {
          connectionId: connId,
          endpoint: payload.endpoint,
          accelerator,
          highRam,
          startedAt: Date.now(),
          idleTimeoutMinutes,
          lastActiveAt: Date.now(),
        },
        async () => {
          await http.send({
            method: 'POST',
            path: 'tun/m/unassign/{endpoint}',
            params: { endpoint: payload.endpoint },
            headers: { 'x-colab-tunnel': 'Google' },
            accept: [200, 204, 404],
          })
        },
      )

      return {
        data: {
          endpoint: payload.endpoint,
          accelerator: payload.accelerator ?? accelerator,
          highRam,
          idleTimeoutMinutes,
          hourlyRateCcu: info.consumptionRateHourly,
          balanceCcu: info.balance,
        },
      }
    },
  })

  const stopRuntimeOp = operation({
    id: 'runtimes.stop',
    title: text('Stop Colab runtime', '停止 Colab 运行时'),
    description: 'Stop and unassign an active Google Colab runtime immediately to halt compute unit usage.',
    effect: 'delete',
    input: z.strictObject({
      endpoint: z.string().min(1).max(256).describe('Colab runtime endpoint ID'),
    }),
    preview: ({ endpoint }) => `Google Colab · Stop runtime ${endpoint}`,
    async run(context, { endpoint }) {
      idleMonitor.untrack(context.connection.id, endpoint)
      const res = await context.http.send({
        method: 'POST',
        path: 'tun/m/unassign/{endpoint}',
        params: { endpoint },
        headers: { 'x-colab-tunnel': 'Google' },
        accept: [200, 204, 404],
      })
      if (res.status === 404) {
        throw new IntegrationError(
          `[ORSUS_COLAB_RUNTIME_RECLAIMED] Colab runtime ${endpoint} was already stopped or reclaimed by Google Colab.`,
          'INTEGRATION_FAILED',
          {
            problem: 'not-found',
            local: text(
              'Colab already took this runtime back or stopped it. Start a new runtime when you are ready.',
              '该运行时已被 Google Colab 回收或停止，需要时请重新启动实例。',
            ),
          },
        )
      }
      return { data: { endpoint, stopped: true } }
    },
  })

  const driveCheckOp = operation({
    id: 'drive.check',
    title: text('Verify Google Drive permission', '检查 Google Drive 权限'),
    description: 'Check whether the signed-in Google Colab grant includes Google Drive file access.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const res = await context.http.send({
        method: 'GET',
        path: 'drive/v3/about',
        query: { fields: 'user(emailAddress,displayName)' },
        accept: [401, 403],
      })
      if (res.status === 401) {
        throw new IntegrationError('[ORSUS_COLAB_SIGNIN_EXPIRED] Google sign-in expired.', 'INTEGRATION_FAILED', {
          problem: 'signed-out',
          local: text(
            'Your Google Colab sign-in expired. Sign in again to reconnect.',
            'Google Colab 登录已过期，请重新登录。',
          ),
        })
      }
      if (res.status === 403) {
        throw new IntegrationError(
          '[ORSUS_COLAB_NO_DRIVE_SCOPE] Google Drive permission was not ticked during sign-in.',
          'INTEGRATION_FAILED',
          {
            problem: 'forbidden',
            local: text(
              'Google Drive permission was not ticked during sign-in. Sign in again and allow Drive file access.',
              '登录时未勾选 Google Drive 权限，请重新登录并勾选允许访问云端硬盘文件。',
            ),
          },
        )
      }
      const parsed = z.object({
        user: z.object({
          emailAddress: z.string().optional(),
          displayName: z.string().optional(),
        }).optional(),
      }).parse(parseColabJson(res.text()))
      return {
        data: [{
          name: parsed.user?.displayName || parsed.user?.emailAddress || 'Google Drive',
          email: parsed.user?.emailAddress ?? '',
          driveAccess: 'granted',
        }],
      }
    },
  })

  return defineApp({
    id: 'colab',
    name: 'Google Colab',
    family: 'ai',
    cost: 'own-account',
    mark: 'colab',
    summary: text(
      'Run Python notebooks and GPU/TPU workloads on Google Colab with one-click Google sign-in, live CCU tracking, and idle auto-stop',
      '一键连接 Google Colab：运行笔记本与 GPU/TPU 任务、实时查看计算单元消耗并自动停止空闲实例',
    ),
    server: { kind: 'fixed', url: COLAB_API_ORIGIN, editable: true },
    auth: [googleAuth],
    operations: [usageOp, listRuntimesOp, startRuntimeOp, stopRuntimeOp, driveCheckOp],
    presentation: {
      accent: '#f9ab00',
      views: [
        {
          id: 'usage',
          title: text('Compute units', '计算单元'),
          operation: 'usage.read',
          input: {},
          empty: text('No compute unit data', '暂无计算单元信息'),
        },
        {
          id: 'runtimes',
          title: text('Active runtimes', '运行中实例'),
          operation: 'runtimes.list',
          input: {},
          empty: text('No active Colab runtimes', '当前无运行中的 Colab 实例'),
        },
      ],
      results: {
        'usage.read': { kind: 'items', title: 'summary', details: ['eligibleGpus', 'eligibleTpus', 'freeQuotaState'] },
        'runtimes.list': { kind: 'items', title: 'endpoint', details: ['accelerator', 'shape', 'status'] },
        'drive.check': { kind: 'items', title: 'name', details: ['email', 'driveAccess'] },
      },
    },
    examples: [
      text('Check my Colab compute units and active GPU runtimes', '查看我的 Google Colab 剩余计算单元与运行中的 GPU 实例'),
      text('Start a T4 GPU runtime in Colab and run my training notebook', '在 Colab 启动一台 T4 GPU 实例并运行训练脚本'),
      text('Stop all idle Google Colab runtimes', '停止所有空闲中的 Google Colab 实例'),
    ],
    tested: 'Google Colab API stand-in fixtures & official googlecolab/colab-mcp stdio stand-in',
    async check(context) {
      const { info } = await fetchCcuInfo(context)
      return {
        account: 'Google Colab',
        detail: text(
          `${info.balance.toFixed(1)} CCU · ${info.activeAssignmentsCount} active`,
          `剩余 ${info.balance.toFixed(1)} 计算单元 · ${info.activeAssignmentsCount} 个运行中`,
        ),
      }
    },
  })
}

/** Default static Google Colab app definition. */
export const colabApp: AppDefinition = createColabApp()
