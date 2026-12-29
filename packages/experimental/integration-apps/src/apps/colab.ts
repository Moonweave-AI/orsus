/**
 * Google Colab through Google's official command line tool: the person signs in to the tool on Google's own page, and
 * Orsus lists, starts, uses, and stops runtimes with it. Starting a runtime always asks first and names the hardware.
 * Orsus never stops a runtime by itself, because the tool cannot say whether code is running on it.
 * @module @moonweaveai/orsus-experimental-integration-apps/colab
 */

import { randomBytes } from 'node:crypto'
import { defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { colabError, type ColabRun, type ColabTool } from './colab-tool.ts'

/** Hardware a runtime can have, in the spelling of the official tool. */
export const COLAB_ACCELERATORS = ['CPU', 'T4', 'L4', 'G4', 'A100', 'H100', 'V5E1', 'V6E1'] as const

/** One kind of Colab hardware. */
export type ColabAccelerator = typeof COLAB_ACCELERATORS[number]

/** One running (or just lost) runtime as the app shows it. */
export interface ColabRuntimeRow {
  readonly id: string
  readonly hardware: string
  readonly shape: string
  /** `orsus` started by Orsus, `other` started elsewhere, `gone` taken back by Colab. */
  readonly source: 'orsus' | 'other' | 'gone'
  /** Time since Orsus started it; empty when another program did. */
  readonly runningFor: string
}

const text = (en: string, zh: string): LocalText => ({ en, zh })

const READ_MS = 180_000
const START_MS = 600_000

/** Marker of the message that carries Google's sign-in page to the connect dialog. */
export const COLAB_SIGN_IN_MARKER = '[ORSUS_COLAB_SIGN_IN]'

const runtimeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u)

/**
 * Name a new runtime.
 * @param now - Unix milliseconds.
 * @returns a runtime name that holds its start time, so it stays known after a restart.
 */
export function colabRuntimeName(now: number): string {
  return `orsus-${Math.floor(now / 1000).toString(36)}-${randomBytes(3).toString('hex')}`
}

function runningFor(name: string, now: number): string {
  const started = /^orsus-([0-9a-z]+)-[0-9a-f]{6}$/.exec(name)?.[1]
  if (started === undefined) return ''
  const minutes = Math.max(0, Math.floor((now / 1000 - Number.parseInt(started, 36)) / 60))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/**
 * Read the answer of `colab usage`.
 * @param output - standard output.
 * @returns balance, hourly rate, and active runtimes.
 * @throws IntegrationError when a line is missing.
 */
export function parseColabUsage(output: string): { readonly balance: number; readonly ratePerHour: number; readonly active: number } {
  const lines = ['Current balance: (-?\\d+(?:\\.\\d+)?) compute units', 'Usage rate: (-?\\d+(?:\\.\\d+)?)/hr', 'Active assignments: (\\d+)']
  const found = new RegExp(`^${lines.join('\\r?\\n')}\\r?$`, 'm').exec(output)
  if (found === null) throw colabError('UNREADABLE', 'INTEGRATION_BAD_ANSWER')
  return { balance: Number(found[1]), ratePerHour: Number(found[2]), active: Number(found[3]) }
}

/**
 * Read the answer of `colab sessions`.
 * @param output - standard output.
 * @param now - Unix milliseconds.
 * @returns the runtimes Colab reports.
 * @throws IntegrationError on a line of any other form.
 */
export function parseColabSessions(output: string, now: number): readonly ColabRuntimeRow[] {
  const rows: ColabRuntimeRow[] = []
  for (const line of output.split(/\r?\n/)) {
    if (line.trim() === '' || /^\[colab\] (?:No active sessions found on server\.|Pruned \d+ stale local session\(s\)\.)$/.test(line)) continue
    const found = /^\[([^\]]+)\] (\S+) \| Hardware: ([^|]+?) \| Shape: ([^|]+?) \| Variant: \S+$/.exec(line)
    const [, name, endpoint, hardware, shape] = found ?? []
    if (name === undefined || endpoint === undefined || hardware === undefined || shape === undefined) {
      throw colabError('UNREADABLE', 'INTEGRATION_BAD_ANSWER')
    }
    rows.push({
      id: name === '?' ? endpoint : name,
      hardware,
      shape,
      source: name.startsWith('orsus-') ? 'orsus' : 'other',
      runningFor: runningFor(name, now),
    })
  }
  return rows
}

async function listRuntimes(tool: ColabTool, connection: string, signal: AbortSignal): Promise<readonly ColabRuntimeRow[]> {
  const before = await tool.recorded(connection)
  const listed = await tool.colab(connection, ['sessions'], { signal, limitMs: READ_MS })
  const now = Date.now()
  const live = parseColabSessions(listed.stdout, now)
  const gone = before
    .filter(name => name.startsWith('orsus-') && !live.some(row => row.id === name))
    .map((name): ColabRuntimeRow => ({ id: name, hardware: '', shape: '', source: 'gone', runningFor: runningFor(name, now) }))
  return [...live, ...gone]
}

/**
 * Stop every runtime Orsus started with a connection, as signing out does.
 * @param tool - the official tool.
 * @param connection - connection id.
 * @param signal - cancels the work.
 */
export async function stopColabRuntimes(tool: ColabTool, connection: string, signal: AbortSignal): Promise<void> {
  if (!(await tool.recorded(connection)).some(name => name.startsWith('orsus-'))) return
  for (const row of await listRuntimes(tool, connection, signal)) {
    if (row.source === 'orsus') await tool.colab(connection, ['stop', '-s', row.id], { signal, limitMs: READ_MS })
  }
}

function readUsage(tool: ColabTool, connection: string, signal: AbortSignal): Promise<ColabRun> {
  return tool.colab(connection, ['usage'], { signal, limitMs: READ_MS })
}

/**
 * Finish a sign-in that waits for its code, confirm a stored one, or start a new one.
 * @param tool - the official tool.
 * @param context - connection and the values of the sign-in form.
 * @returns the output of `colab usage`.
 * @throws IntegrationError; {@link COLAB_SIGN_IN_MARKER} carries the page the person has to open.
 */
async function signIn(tool: ColabTool, context: AppContext): Promise<ColabRun> {
  const connection = context.connection.id
  const flow = context.secret('flow')
  const code = context.secret('code')?.trim()
  if (flow !== undefined && code !== undefined && code !== '') {
    const finished = await tool.finishSignIn(flow, connection, code)
    if (finished !== undefined) return finished
  }
  if (await tool.signedIn(connection)) {
    try {
      return await readUsage(tool, connection, context.signal)
    } catch (error: unknown) {
      if (!(error instanceof IntegrationError) || error.problem !== 'signed-out') throw error
    }
  }
  const started = await tool.beginSignIn(context.signal)
  throw new IntegrationError(
    `${COLAB_SIGN_IN_MARKER} flow=${started.flow} url=${started.url}`, 'INTEGRATION_FAILED', { problem: 'signed-out' },
  )
}

/**
 * Create the Google Colab {@link AppDefinition}.
 * @param tool - the official command line tool.
 * @returns the app.
 */
export function createColabApp(tool: ColabTool): AppDefinition {
  const usageOp = operation({
    id: 'usage.read',
    title: text('Compute units', '计算单元'),
    description: 'Read the Google Colab compute unit balance, the units used per hour, and the number of running runtimes.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const usage = parseColabUsage((await readUsage(tool, context.connection.id, context.signal)).stdout)
      return {
        data: [{ ...usage, summary: `${usage.balance.toFixed(2)} CCU · ${usage.ratePerHour.toFixed(2)} CCU/h · ${usage.active}` }],
      }
    },
  })

  const listOp = operation({
    id: 'runtimes.list',
    title: text('Running runtimes', '运行中的实例'),
    description: 'List running Google Colab runtimes with their hardware and how long ago Orsus started them. Colab does not say whether code is running on them.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await listRuntimes(tool, context.connection.id, context.signal)
      return { data: rows.map(row => ({ ...row })) }
    },
  })

  const startOp = operation({
    id: 'runtimes.start',
    title: text('Start a runtime', '启动实例'),
    description: 'Start a Google Colab runtime with the named hardware. It uses compute units until it is stopped with runtimes.stop; Orsus does not stop it by itself.',
    effect: 'write',
    requireApproval: true,
    input: z.strictObject({
      accelerator: z.enum(COLAB_ACCELERATORS).default('CPU').describe('Hardware: CPU, a GPU (T4, L4, G4, A100, H100), or a TPU (V5E1, V6E1)'),
      highRam: z.boolean().default(false).describe('Ask for the high-RAM machine'),
    }),
    preview: ({ accelerator, highRam }) => {
      const kind = accelerator === 'CPU' ? 'CPU' : `${accelerator} ${accelerator.startsWith('V') ? 'TPU' : 'GPU'}`
      return `Google Colab · Start a ${kind} runtime${highRam ? ' with high RAM' : ''}. `
        + 'It uses your Colab compute units until you stop it; Orsus does not stop it by itself.'
    },
    async run(context, { accelerator, highRam }) {
      const connection = context.connection.id
      const name = colabRuntimeName(Date.now())
      const flag = accelerator === 'CPU' ? [] : [accelerator.startsWith('V') ? '--tpu' : '--gpu', accelerator]
      try {
        await tool.colab(connection, ['new', '-s', name, ...flag, ...highRam ? ['--high-mem'] : []], { signal: context.signal, limitMs: START_MS })
      } catch (error: unknown) {
        if (accelerator !== 'CPU' && error instanceof IntegrationError && error.problem === 'rejected'
          && parseColabUsage((await readUsage(tool, connection, context.signal)).stdout).balance <= 0) {
          throw colabError('NO_CCU', 'INTEGRATION_NOT_ALLOWED')
        }
        throw error
      }
      return { data: { runtime: name, hardware: accelerator, highRam } }
    },
  })

  const runOp = operation({
    id: 'runtimes.run',
    title: text('Run code', '运行代码'),
    description: 'Run Python code on a running Google Colab runtime and return what it prints. Variables stay between calls.',
    effect: 'write',
    input: z.strictObject({
      runtime: runtimeId.describe('Runtime id from runtimes.list or runtimes.start'),
      code: z.string().min(1).max(100_000).describe('Python code'),
      waitMinutes: z.number().int().min(1).max(720).default(10).describe('How long to wait for the code to finish'),
    }),
    preview: ({ runtime, code }) => `Google Colab · Run on ${runtime}:\n${code}`,
    async run(context, { runtime, code, waitMinutes }) {
      const limit = AbortSignal.timeout(waitMinutes * 60_000)
      try {
        const done = await tool.colab(context.connection.id, ['exec', '-s', runtime, '--timeout', '0'], {
          signal: AbortSignal.any([context.signal, limit]), limitMs: waitMinutes * 60_000 + 60_000, stdin: code,
        })
        return { data: { runtime, output: done.stdout.slice(-20_000), errors: done.stderr.slice(-4_000) } }
      } catch (error: unknown) {
        // Ending the local program does not interrupt the runtime.
        if (limit.aborted || context.signal.aborted) throw colabError('STILL_RUNNING')
        throw error
      }
    },
  })

  const stopOp = operation({
    id: 'runtimes.stop',
    title: text('Stop a runtime', '停止实例'),
    description: 'Stop a Google Colab runtime so it uses no more compute units. Files on it are lost.',
    effect: 'write',
    input: z.strictObject({ runtime: runtimeId.describe('Runtime id from runtimes.list') }),
    preview: ({ runtime }) => `Google Colab · Stop runtime ${runtime}. Code running on it ends and its files are lost.`,
    async run(context, { runtime }) {
      await tool.colab(context.connection.id, ['stop', '-s', runtime], { signal: context.signal, limitMs: READ_MS })
      return { data: { runtime, stopped: true } }
    },
  })

  return defineApp({
    id: 'colab',
    name: 'Google Colab',
    family: 'ai',
    cost: 'own-account',
    mark: 'colab',
    summary: text(
      'Run Python on Google Colab CPUs, GPUs, and TPUs with your own Google account',
      '用你自己的 Google 账号在 Colab 的 CPU、GPU、TPU 上运行 Python',
    ),
    server: { kind: 'fields', address: () => 'https://colab.research.google.com' },
    auth: [{
      id: 'google',
      label: text('Google account', 'Google 账号'),
      kind: 'fields',
      fields: [
        { key: 'flow', label: text('Sign-in', '登录'), kind: 'secret', required: false },
        { key: 'code', label: text('Code from Google', 'Google 显示的验证码'), kind: 'secret', required: false },
      ],
      help: text(
        "Sign in on Google's page with Google's Colab command line tool, then paste the code Google shows.",
        '在 Google 的页面上登录 Google 官方的 Colab 命令行工具，再把页面显示的验证码粘贴回来。',
      ),
      authorize: request => request,
    }],
    operations: [usageOp, listOp, startOp, runOp, stopOp],
    presentation: {
      accent: '#f9ab00',
      views: [
        {
          id: 'runtimes',
          title: text('Running runtimes', '运行中的实例'),
          operation: 'runtimes.list',
          input: {},
          empty: text('No runtime is running', '没有正在运行的实例'),
          action: { operation: 'runtimes.stop', label: text('Stop', '停止'), input: { runtime: '{{id}}' } },
        },
        {
          id: 'usage',
          title: text('Compute units', '计算单元'),
          operation: 'usage.read',
          input: {},
          empty: text('No compute unit data', '暂无计算单元信息'),
        },
      ],
      results: {
        'usage.read': { kind: 'items', title: 'summary' },
        'runtimes.list': {
          kind: 'items',
          title: 'id',
          details: ['hardware', 'shape', 'runningFor'],
          state: {
            field: 'source',
            values: {
              orsus: { label: text('Started by Orsus', '由 Orsus 启动'), tone: 'active' },
              other: { label: text('Started elsewhere', '在别处启动'), tone: 'neutral' },
              gone: { label: text('Taken back by Colab', '已被 Colab 回收'), tone: 'warning' },
            },
          },
        },
      },
    },
    examples: [
      text('Show my Colab compute units and running runtimes', '查看我的 Colab 计算单元和运行中的实例'),
      text('Start a T4 runtime in Colab and run a quick test', '在 Colab 启动一个 T4 实例并运行一段测试代码'),
      text('Stop the Colab runtimes I no longer need', '停止我不再需要的 Colab 实例'),
    ],
    tested: 'google-colab-cli 0.8.1 stand-in',
    async check(context) {
      const usage = parseColabUsage((await signIn(tool, context)).stdout)
      return {
        account: 'Google Colab',
        detail: text(
          `${usage.balance.toFixed(1)} compute units · ${usage.active} running`,
          `剩余 ${usage.balance.toFixed(1)} 计算单元 · ${usage.active} 个运行中`,
        ),
      }
    },
  })
}
