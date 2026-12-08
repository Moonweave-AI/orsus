/**
 * Built-in native Orsus harness execution adapter (`harnessId: 'orsus'`).
 * Enables UI-dispatched Fleet runs and multi-harness Fan-Out comparisons to
 * execute natively inside Orsus via an in-process Agent session (`ctx.agents`
 * with `ctx.agentDefaultModel` and `ctx.agentPresets` fallback) even when no
 * delegating parent Agent exists.
 *
 * @module @moonweaveai/orsus-subagent/harness-native
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@moonweaveai/orsus-agent'
import { createUserMessage, type ContentBlock } from '@moonweaveai/orsus-llm'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import type {
  HarnessAdapterRunResult,
  HarnessExecutionAdapter,
  HarnessExecutionHandle,
  HarnessExecutionRequest,
} from './harness-registry.ts'

interface DuckAgentDefaultModel {
  currentSelection(): AgentOptions
}

interface DuckAgentPresets {
  mount(ctx: Context, presetId: string): Promise<void>
  list?(): readonly { readonly id: string }[]
}

function textFromContent(content: readonly ContentBlock[]): string {
  return content
    .filter((block): block is { readonly type: 'text'; readonly text: string } => block.type === 'text')
    .map(block => block.text)
    .join('')
}

/**
 * Create the built-in `HarnessExecutionAdapter` for the `orsus` ("Orsus Native") harness.
 * Delegates via `ctx.subagents` (`spawn`) when a live parent Agent is present and the
 * provider is mounted; otherwise spins up a durable in-process Orsus Agent session
 * through `ctx.agents` with `agentDefaultModel` and `agentPresets` fallback so users
 * can open, inspect, and continue the conversation directly.
 * @param ctx - Host Cordis context carrying `agents` and optional `agentDefaultModel`, `agentPresets`, and `subagents`.
 * @returns Built-in `orsus` execution adapter.
 */
export function createOrsusNativeAdapter(ctx: Context): HarnessExecutionAdapter {
  return {
    harnessId: 'orsus',
    family: 'orsus',
    providerName: 'spawn',
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
    async start(request: HarnessExecutionRequest): Promise<HarnessExecutionHandle> {
      // 1. Live parent Agent path: prefer subagent `spawn` provider when available.
      const subagents = ctx.get('subagents')
      if (
        request.parent !== undefined
        && subagents !== undefined
        && subagents.getProvider('spawn') !== undefined
      ) {
        const activation = await subagents.startActivation({
          provider: 'spawn',
          label: request.label,
          request: {
            cwd: request.cwd,
            prompt: [{ type: 'text', text: request.prompt }],
            parent: request.parent,
          },
          signal: request.signal,
          delivery: 'caller',
        })
        const parent = request.parent
        return {
          sessionId: String(activation.childId),
          result: activation.result.then((res): HarnessAdapterRunResult => {
            const text = textFromContent(res.output)
            return {
              output: text,
              stopReason: res.stopReason,
              ...(res.diagnostic === undefined ? {} : { diagnostic: res.diagnostic }),
            }
          }),
          async steer(message: string): Promise<boolean> {
            try {
              await subagents.sendMessage(
                parent,
                activation.childId,
                [{ type: 'text', text: message }],
                { signal: request.signal },
              )
              return true
            } catch {
              return false
            }
          },
          interrupt(): void {
            subagents.interrupt(activation.childId, { kind: 'ancestor', agent: parent })
          },
          dispose(): Promise<void> {
            return activation.dispose()
          },
        }
      }

      // 2. Root / UI-dispatched Fleet & Fan-Out path: launch a real in-process Orsus Agent session.
      const agents = ctx.get('agents')
      if (agents === undefined) {
        throw new Error('harness-native: ctx.agents is not mounted for native "orsus" execution')
      }
      const defaultModel = ctx.get('agentDefaultModel' as string) as DuckAgentDefaultModel | undefined
      const presets = ctx.get('agentPresets' as string) as DuckAgentPresets | undefined
      let resolvedOptions: AgentOptions | undefined
      if (defaultModel !== undefined) {
        try {
          resolvedOptions = defaultModel.currentSelection()
        } catch {
          // Leave undefined so the agent factory uses its own configured defaults.
        }
      }

      const sessionId = `fleet-${randomUUID()}` as SessionId
      const handle: AgentHandle = await agents.create({
        sessionId,
        signal: request.signal,
        meta: { cwd: request.cwd },
        ...(resolvedOptions === undefined ? {} : { agentOptions: resolvedOptions }),
        setup: async (agentCtx: Context) => {
          if (presets !== undefined) {
            const preferredPreset = presets.list?.()[0]?.id ?? 'default'
            try {
              await presets.mount(agentCtx, preferredPreset)
            } catch {
              // Fall back to base Agent tools when the default preset is unavailable.
            }
          }
        },
      })

      const agent: Agent = handle.agent
      if (request.permissionMode === 'ask' || request.permissionMode === 'auto') {
        try {
          setApprovalPolicy(agent.session, request.permissionMode)
        } catch {
          // Policy attachment is best-effort when user-approval plugin is absent.
        }
      }

      let output = ''
      let sawDelta = false
      let inputTokens = 0
      let outputTokens = 0
      let settled = false
      let disposed = false
      const callNames = new Map<string, string>()
      const resultDeferred = Promise.withResolvers<HarnessAdapterRunResult>()

      const finish = (outcome: HarnessAdapterRunResult): void => {
        if (settled) return
        settled = true
        stopEvents()
        request.signal.removeEventListener('abort', onAbort)
        resultDeferred.resolve(outcome)
      }

      const stopEvents = ctx.on('session/event', (session: Session, event: SessionEvent) => {
        if (session.id !== agent.id || settled) return
        if (event.type === 'assistant/message') {
          const text = textFromContent(event.data.message.content)
          if (text.length > 0) {
            if (!sawDelta) {
              output += (output.length > 0 ? '\n' : '') + text
              request.onEvent({
                kind: 'output-chunk',
                runId: request.runId,
                harnessId: request.descriptor.id,
                timestamp: Date.now(),
                text,
              })
            } else {
              output = text
            }
          }
          const usage = event.data.usage
          if (usage !== undefined) {
            inputTokens += usage.inputTokens
            outputTokens += usage.outputTokens
            request.onEvent({
              kind: 'telemetry',
              runId: request.runId,
              harnessId: request.descriptor.id,
              timestamp: Date.now(),
              telemetry: {
                inputTokens,
                outputTokens,
                totalTokens: inputTokens + outputTokens,
                costUsd: 0,
              },
            })
          }
        } else if (event.type === 'tool/call') {
          const callId = String(event.data.callId)
          callNames.set(callId, event.data.name)
          request.onEvent({
            kind: 'tool-call',
            runId: request.runId,
            harnessId: request.descriptor.id,
            timestamp: Date.now(),
            toolName: event.data.name,
            callId,
            status: 'started',
          })
        } else if (event.type === 'tool/result') {
          const callId = String(event.data.message.toolCallId)
          request.onEvent({
            kind: 'tool-call',
            runId: request.runId,
            harnessId: request.descriptor.id,
            timestamp: Date.now(),
            toolName: callNames.get(callId) ?? 'tool',
            callId,
            status: event.data.message.isError ? 'failed' : 'completed',
          })
        } else if (event.type === 'turn/end') {
          const reason = event.data.reason
          const telemetry = {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            costUsd: 0,
          }
          if (reason.kind === 'completed') {
            finish({ output: output.trim(), stopReason: 'completed', telemetry })
          } else if (reason.kind === 'aborted' || reason.kind === 'interrupted' || request.signal.aborted) {
            finish({ output: output.trim(), stopReason: 'aborted', telemetry })
          } else {
            const diagnostic = 'error' in reason && typeof reason.error === 'string'
              ? reason.error
              : `Orsus turn ended with reason "${reason.kind}"`
            finish({ output: output.trim(), stopReason: 'error', diagnostic, telemetry })
          }
        }
      })

      // Also forward streaming text deltas if emitted on the session event bus.
      const streamBus = ctx as Context & {
        on(name: string, listener: (payload: { readonly sessionId?: string; readonly text?: string }) => void): () => void
      }
      const stopStream = streamBus.on('agent/stream/delta', (payload) => {
        if (settled || payload.sessionId !== String(agent.id)) return
        if (typeof payload.text === 'string' && payload.text.length > 0) {
          sawDelta = true
          output += payload.text
          request.onEvent({
            kind: 'output-chunk',
            runId: request.runId,
            harnessId: request.descriptor.id,
            timestamp: Date.now(),
            text: payload.text,
          })
        }
      })

      const onAbort = (): void => {
        try {
          agent.cancel({ kind: 'user' })
        } catch {
          // Agent may already be settling.
        }
      }
      request.signal.addEventListener('abort', onAbort, { once: true })

      const initialMessage = createUserMessage({
        content: [{ type: 'text', text: request.prompt }],
        source: { kind: 'user' },
      })
      agent.followup(initialMessage)

      const disposeAll = async (): Promise<void> => {
        if (disposed) return
        disposed = true
        stopEvents()
        stopStream()
        request.signal.removeEventListener('abort', onAbort)
        if (!settled) {
          finish({
            output: output.trim(),
            stopReason: request.signal.aborted ? 'aborted' : 'completed',
            telemetry: {
              inputTokens,
              outputTokens,
              totalTokens: inputTokens + outputTokens,
              costUsd: 0,
            },
          })
        }
        await handle.dispose().catch(() => undefined)
      }

      return {
        sessionId: String(agent.id),
        result: resultDeferred.promise.finally(() => {
          stopStream()
        }),
        steer(message: string): Promise<boolean> {
          if (settled || disposed) return Promise.resolve(false)
          try {
            agent.steer(createUserMessage({
              content: [{ type: 'text', text: message }],
              source: { kind: 'user' },
            }))
            return Promise.resolve(true)
          } catch {
            return Promise.resolve(false)
          }
        },
        interrupt(): void {
          onAbort()
        },
        dispose: disposeAll,
      }
    },
  }
}
