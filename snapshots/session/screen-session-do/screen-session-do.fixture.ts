/**
 * Mounts `ctx.screenSession` over a deterministic clock and `FakeDisplayProvider`, registers a
 * display-action tool emitting overlay marks in persisted result metadata, gates committing
 * intents through `ctx.approval` + `enterReview`/`resolveReview`, and closes the full-screen
 * session cleanly at turn end without touching a live OS display.
 */

import type { Context } from '@moonweaveai/cordis'
import type { PreToolDecision } from '@moonweaveai/orsus-tools'
import type { ScreenSessionHandle } from '../../../packages/experimental/screen-session/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

const { systemClock } = await loadFixtureModule('packages/util/time/src/index.ts') as typeof import('@moonweaveai/orsus-util-time')
const { defineTool } = await loadFixtureModule('packages/core/tools/src/index.ts') as typeof import('@moonweaveai/orsus-tools')
const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const { Config: ScreenSessionConfig, createScreenSessionPlugin, FakeDisplayProvider } = await loadFixtureModule('packages/experimental/screen-session/src/index.ts') as typeof import('../../../packages/experimental/screen-session/src/index.ts')
export const name = 'screen-session-do-fixture'

const TOOL_NAME = 'screen_display'

interface DisplayToolResult {
  readonly method: string
  readonly displayId: string
  readonly intent?: string
  readonly tier?: 1 | 2 | 3
  readonly dispatched?: boolean
  readonly verified?: boolean
  readonly width?: number
  readonly height?: number
  readonly marks?: readonly {
    readonly n: number
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly label: string
    readonly kind: 'target'
  }[]
}

function toJsonValue(result: DisplayToolResult): JsonValue {
  return {
    method: result.method,
    displayId: result.displayId,
    ...(result.intent === undefined ? {} : { intent: result.intent }),
    ...(result.tier === undefined ? {} : { tier: result.tier }),
    ...(result.dispatched === undefined ? {} : { dispatched: result.dispatched }),
    ...(result.verified === undefined ? {} : { verified: result.verified }),
    ...(result.width === undefined ? {} : { width: result.width }),
    ...(result.height === undefined ? {} : { height: result.height }),
    ...(result.marks === undefined ? {} : {
      marks: result.marks.map(mark => ({
        n: mark.n,
        x: mark.x,
        y: mark.y,
        w: mark.w,
        h: mark.h,
        label: mark.label,
        kind: mark.kind,
      })),
    }),
  }
}

/**
 * Mount `ctx.screenSession`, `FakeDisplayProvider`, the display tool, and the scripted Allow approver.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  const fixedClock = { ...systemClock, now: () => new Date(Date.UTC(2026, 11, 15, 12, 0, 0)) }
  const provider = new FakeDisplayProvider({ clock: fixedClock })
  const handles = new Map<string, ScreenSessionHandle>()
  let markCounter = 0

  await ctx.plugin(createScreenSessionPlugin({ clock: fixedClock }), ScreenSessionConfig({}))

  await ctx.plugin({
    name: 'screen-session-do-wire',
    inject: ['screenSession', 'tools'],
    apply: (inner: Context) => {
      const disposeProvider = inner.screenSession.registerDisplayProvider(provider)
      const tool = defineTool({
        name: TOOL_NAME,
        description: 'Capture or act on the active full-screen display with optional committing intent and overlay marks.',
        parameters: {
          method: {
            type: 'string',
            required: true,
            enum: ['screenshot', 'click'] as const,
            description: 'Display action to run: screenshot or click.',
          },
          x: { type: 'number', description: 'Display X coordinate in points for click.' },
          y: { type: 'number', description: 'Display Y coordinate in points for click.' },
          label: { type: 'string', description: 'Human-readable target label for overlay marks.' },
          intent: {
            type: 'string',
            enum: ['none', 'send', 'submit', 'delete', 'publish', 'pay'] as const,
            description: 'Declared committing intent; committing intents require approval.',
          },
          tier: {
            type: 'integer',
            enum: [1, 2, 3] as const,
            description: 'Input dispatch tier (1 AX, 2 per-process, 3 HID).',
          },
        } as const,
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: { method: { type: 'string', required: true } },
          } as const,
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
          presentationMeta: (_args, value) => {
            if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
            const record = value as Record<string, JsonValue>
            const meta: Record<string, JsonValue> = {}
            if (record['displayId'] !== undefined) meta['displayId'] = record['displayId']
            if (record['intent'] !== undefined) meta['intent'] = record['intent']
            if (record['tier'] !== undefined) meta['tier'] = record['tier']
            if (record['marks'] !== undefined) meta['marks'] = record['marks']
            return meta
          },
        },
        async execute(args, exec) {
          const sessionId = exec.agent?.session.id
          const handle = sessionId === undefined ? undefined : handles.get(sessionId)
          if (handle === undefined) {
            throw new Error('No active screen session is bound to this Session.')
          }
          if (args.method === 'screenshot') {
            inner.screenSession.markInputVerified(handle.id)
            inner.screenSession.updateStep(handle.id, { label: 'Looking at the screen' })
            const frame = await provider.capture(handle.spec.display.id)
            return toJsonValue({
              method: 'screenshot',
              displayId: frame.displayId,
              width: frame.width,
              height: frame.height,
            })
          }
          const x = args.x ?? 0
          const y = args.y ?? 0
          const label = args.label ?? 'Display target'
          const intent = args.intent ?? 'none'
          const tier = (args.tier ?? 1) as 1 | 2 | 3
          const mark = {
            n: ++markCounter,
            x: Math.max(0, x - 32),
            y: Math.max(0, y - 16),
            w: 64,
            h: 32,
            label,
            kind: 'target' as const,
          }
          inner.screenSession.updateStep(handle.id, { label: `Clicking ${label}`, stepIndex: mark.n })
          inner.screenSession.markInputDispatched(handle.id, { action: 'click', tier, label })
          const receipt = await provider.dispatchInput(handle.spec.display.id, {
            kind: 'click',
            x,
            y,
            tier,
            intent,
            label,
          })
          return toJsonValue({
            method: 'click',
            displayId: handle.spec.display.id,
            intent,
            tier: receipt.tier,
            dispatched: receipt.dispatched,
            verified: receipt.verified,
            marks: [mark],
          })
        },
      })
      inner.tools.register(tool)
      inner.tools.attestEffect(tool, { plugin: 'screen-session-do-fixture', effect: 'write' })

      inner.effect(() => [
        disposeProvider,
        inner.on('agent/pre-step', async ({ agent }, next) => {
          if (!handles.has(agent.session.id)) {
            setApprovalPolicy(agent.session, 'ask')
            const spec = inner.screenSession.resolve({
              session: agent.session.id,
              modelRoute: {
                provider: 'orsus-official',
                model: 'orsus-v4-flash',
                inputModalities: ['text', 'image'],
              },
            })
            const handle = await inner.screenSession.open(spec, { kind: 'human', id: 'person-1' })
            inner.screenSession.startWorking(handle.id, { label: 'Starting full-screen task' })
            handles.set(agent.session.id, handle)
          }
          return next()
        }),
        inner.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
          const decision = await next()
          if (decision.kind === 'deny' || exec.name !== TOOL_NAME || exec.agent === undefined) return decision
          const parsed = typeof exec.arguments === 'object' && exec.arguments !== null
            ? exec.arguments as Record<string, unknown>
            : undefined
          if (parsed?.['method'] === 'click' && parsed['intent'] === 'send') {
            const label = typeof parsed['label'] === 'string' ? parsed['label'] : 'Send'
            return {
              kind: 'ask',
              reason: `Full-screen commit action (${label}): send email to test@example.invalid.`,
            }
          }
          return decision
        }),
        inner.on('approval/request', (req) => {
          const handle = handles.get(req.agent.session.id)
          if (handle !== undefined && req.requestId !== undefined) {
            inner.screenSession.enterReview(handle.id, req.requestId)
            inner.screenSession.resolveReview(handle.id, req.requestId, 'allowed-once')
          }
          return Promise.resolve('allowed-once' as const)
        }),
        inner.on('agent/turn-stopping', ({ agent }) => {
          const handle = handles.get(agent.session.id)
          if (handle !== undefined) {
            inner.screenSession.markInputVerified(handle.id)
            inner.screenSession.finish(handle.id, 'done', 'Exported the deck and sent the email after approval.')
          }
        }),
      ])
    },
  })
}
