/**
 * Real Host-backed AI execution runner for Space Docs AI Blocks.
 * Dispatches real prompts with document title and body context to the Host session/assistant pipeline
 * (with live streaming chunk callbacks) or falls back to the Knowledge controller when available.
 * Never fabricates mock output: reports `{ ok: false, reason: 'unconfigured' }` when no model is mounted.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/ai-runner
 */

import type { Context } from '@moonweaveai/cordis'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'

/** Supported AI Block presets. */
export type AiBlockPreset = 'meeting_notes' | 'summary' | 'action_items' | 'custom'

/** Request dispatched by an AI Block to the Host assistant/model pipeline. */
export interface DocsAiRequest {
  readonly preset: AiBlockPreset
  readonly prompt: string
  readonly docId: string
  readonly docTitle: string
  readonly docBody: string
  readonly lang: string
  readonly signal: AbortSignal
  /** Resident whose identity and instructions the run uses; the default assistant when absent. */
  readonly agentId?: string
  /** Invoked incrementally as streamed text arrives from the Host model. */
  readonly onChunk?: (accumulatedText: string) => void
}

/** Structured outcome returned by {@link DocsAiRunner}. */
export type DocsAiResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'unconfigured' | 'aborted' | 'failed'; readonly detail?: string }

/** Async runner connecting Docs AI Blocks to the live Host model/assistant pipeline. */
export type DocsAiRunner = (request: DocsAiRequest) => Promise<DocsAiResult>

interface MinimalContentPart {
  readonly type: string
  readonly text?: string
}

interface MinimalEventEntry {
  readonly type: string
  readonly event: {
    readonly type: string
    readonly data?: {
      readonly chunk?: { readonly type?: string; readonly text?: string; readonly delta?: string }
      readonly message?: { readonly content?: readonly MinimalContentPart[] }
      readonly reason?: { readonly kind?: string; readonly error?: { readonly code?: string; readonly message?: string } }
    }
  }
}

interface MinimalSessionBinding {
  readonly session: {
    prompt(content: readonly { readonly type: 'text'; readonly text: string }[], mode: 'queue' | 'steer', signal?: AbortSignal): Promise<{ readonly ok: boolean; readonly error?: { readonly code?: string; readonly message?: string } }>
    cancel?(): Promise<unknown>
  }
  readonly events?: {
    getSnapshot(): { readonly entries: readonly MinimalEventEntry[] }
    subscribe(listener: () => void): () => void
  }
}

interface MinimalSessionRef {
  readonly ready: Promise<MinimalSessionBinding>
  release(): void
}

interface MinimalSessionsService {
  create?(opts?: {
    readonly workspaceId?: string
    readonly ephemeral?: boolean
    readonly hidden?: boolean
    readonly purpose?: string
  }): Promise<string>
  retain?(target: string, opts: { readonly source: string; readonly signal?: AbortSignal }): MinimalSessionRef
  delete?(sessionId: string): Promise<unknown>
  remove?(sessionId: string): Promise<unknown>
  archive?(sessionId: string): Promise<unknown>
  close?(sessionId: string): Promise<unknown>
}

interface MinimalWorkspaceScope {
  getSnapshot?(): { readonly defaultWorkspaceId?: string | null; readonly allowedWorkspaceIds?: ReadonlySet<string> }
}

interface MinimalUiWorkspace {
  readonly spaceScope?: MinimalWorkspaceScope
}

interface MinimalKnowledgePort {
  ask?(request: { readonly question: string }, signal: AbortSignal): Promise<{
    readonly ok: boolean
    readonly value?: { readonly answer?: string }
    readonly error?: { readonly code?: string; readonly message?: string }
  }>
}

interface MinimalActStore {
  act(action: string, input: { readonly sessionId: string; readonly agent: string }): Promise<{ readonly ok: boolean }>
}

const MAX_CONTEXT_CHARS = 12_000
const AI_TURN_TIMEOUT_MS = 120_000

/**
 * Assemble the concrete instruction prompt sent to the model for one AI Block preset and document context.
 * @param request - preset kind, user instruction, document title/body, and active locale tag.
 * @returns complete prompt string containing real page context.
 */
export function buildDocsAiPrompt(request: Pick<DocsAiRequest, 'preset' | 'prompt' | 'docTitle' | 'docBody' | 'lang'>): string {
  const isZh = request.lang.toLowerCase().startsWith('zh')
  const extra = request.prompt.trim()
  const contextBody = request.docBody.trim().slice(0, MAX_CONTEXT_CHARS)
  const instruction = (() => {
    switch (request.preset) {
      case 'meeting_notes':
        return isZh
          ? '请根据当前文档内容整理结构化的会议记录（包含：会议要点、关键决策、下一步待办清单），使用简洁 Markdown 输出。'
          : 'Draft structured meeting notes based on this document (Agenda/Highlights, Key Decisions, Next Steps checklist) in clean Markdown.'
      case 'summary':
        return isZh
          ? '请为当前文档生成精炼的核心摘要（先用 1-2 句概括主题，再列出 3-5 条关键要点），使用简洁 Markdown 输出。'
          : 'Summarize this document concisely (1-2 sentence overview followed by 3-5 bullet takeaways) in clean Markdown.'
      case 'action_items':
        return isZh
          ? '请从当前文档中提取所有可执行的待办事项，使用 `- [ ] ` 复选框清单格式列出，并在可行时标明负责人或截止节点。'
          : 'Extract concrete action items from this document as a Markdown `- [ ] ` checklist, noting owners or dates where mentioned.'
      case 'custom':
        return extra || (isZh ? '请基于当前文档内容进行补充和完善。' : 'Help draft and improve content for this document.')
    }
  })()

  const lines = [
    instruction,
    ...(request.preset !== 'custom' && extra !== '' ? [isZh ? `补充要求：${extra}` : `Additional instructions: ${extra}`] : []),
    '',
    isZh ? `文档标题：${request.docTitle}` : `Document title: ${request.docTitle}`,
    ...(contextBody !== '' ? [isZh ? '文档正文：' : 'Document body:', '```markdown', contextBody, '```'] : []),
  ]
  return lines.join('\n')
}

function classifyErrorReason(code: string | undefined, message: string | undefined): 'unconfigured' | 'failed' {
  const combined = `${code ?? ''} ${message ?? ''}`.toLowerCase()
  if (
    combined.includes('api_key')
    || combined.includes('api key')
    || combined.includes('no model')
    || combined.includes('model not')
    || combined.includes('unconfigured')
    || combined.includes('provider')
    || combined.includes('unauthorized')
    || combined.includes('knowledge/unavailable')
  ) {
    return 'unconfigured'
  }
  return 'failed'
}

function extractStreamText(entries: readonly MinimalEventEntry[], startIndex: number): {
  readonly text: string
  readonly finished: boolean
  readonly error?: { readonly code?: string; readonly message?: string }
} {
  let settledText = ''
  let liveDelta = ''
  let finished = false
  let error: { readonly code?: string; readonly message?: string } | undefined

  for (let i = startIndex; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry === undefined) continue
    const ev = entry.event
    if (ev.type === 'assistant/live-chunk') {
      const chunk = ev.data?.chunk
      if (chunk !== undefined) {
        const piece = typeof chunk.delta === 'string'
          ? chunk.delta
          : typeof chunk.text === 'string'
            ? chunk.text
            : ''
        if (piece !== '' && (chunk.type === undefined || chunk.type.includes('text'))) {
          liveDelta += piece
        }
      }
    } else if (ev.type === 'assistant/message') {
      const content = ev.data?.message?.content ?? []
      const joined = content
        .filter(part => part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text ?? '')
        .join('')
      if (joined !== '') {
        settledText = settledText === '' ? joined : `${settledText}\n${joined}`
        liveDelta = ''
      }
    } else if (ev.type === 'turn/end') {
      finished = true
      if (ev.data?.reason?.kind === 'error') {
        error = ev.data.reason.error
      }
    }
  }
  const text = liveDelta !== '' ? (settledText === '' ? liveDelta : `${settledText}\n${liveDelta}`) : settledText
  return { text, finished, ...(error === undefined ? {} : { error }) }
}

/**
 * Create a {@link DocsAiRunner} wired to the browser Cordis context's live `sessions` (streaming)
 * or `remote.knowledgePage` service. Returns `{ ok: false, reason: 'unconfigured' }` when no live
 * assistant/model service is available.
 * @param ctx - browser Cordis context.
 * @returns real Host-backed AI runner.
 */
export function createHostDocsAiRunner(ctx: Context): DocsAiRunner {
  return async (request: DocsAiRequest): Promise<DocsAiResult> => {
    const isAborted = (): boolean => request.signal.aborted
    if (isAborted()) return { ok: false, reason: 'aborted' }
    const prompt = buildDocsAiPrompt(request)

    const sessions = typeof ctx.get === 'function'
      ? (kit.optionalService(ctx, 'sessions') as MinimalSessionsService | undefined)
      : undefined
    const uiWorkspace = typeof ctx.get === 'function'
      ? (kit.optionalService(ctx, 'uiWorkspace') as MinimalUiWorkspace | undefined)
      : undefined

    if (sessions !== undefined && typeof sessions.create === 'function' && typeof sessions.retain === 'function') {
      const scope = uiWorkspace?.spaceScope?.getSnapshot?.()
      const workspaceId = scope?.defaultWorkspaceId ?? (scope?.allowedWorkspaceIds ? [...scope.allowedWorkspaceIds][0] : undefined)
      let ref: MinimalSessionRef | undefined
      let createdSessionId: string | undefined
      const cleanupEphemeralSession = async (sessionId: string | undefined): Promise<void> => {
        if (sessionId === undefined) return
        try {
          if (typeof sessions.delete === 'function') { await sessions.delete(sessionId); return }
          if (typeof sessions.remove === 'function') { await sessions.remove(sessionId); return }
          if (typeof sessions.archive === 'function') { await sessions.archive(sessionId); return }
          if (typeof sessions.close === 'function') { await sessions.close(sessionId) }
        } catch (cleanupErr: unknown) {
          void cleanupErr
        }
      }
      try {
        const sessionId = await sessions.create({
          ...(workspaceId ? { workspaceId } : {}),
          ephemeral: true,
          hidden: true,
          purpose: 'docs-ai-block',
        })
        createdSessionId = sessionId
        if (isAborted()) {
          await cleanupEphemeralSession(createdSessionId)
          return { ok: false, reason: 'aborted' }
        }
        ref = sessions.retain(sessionId, { source: 'controllerOperation', signal: request.signal })
        const binding = await ref.ready
        if (isAborted()) {
          ref.release()
          await cleanupEphemeralSession(createdSessionId)
          return { ok: false, reason: 'aborted' }
        }
        if (request.agentId !== undefined) {
          const store = kit.optionalService(ctx, 'workspaceStore') as MinimalActStore | undefined
          const bound = await store?.act('bindSessionAgent', { sessionId, agent: request.agentId })
          // The run is offered under this agent's name, so it must not proceed as another one.
          if (bound?.ok !== true) {
            ref.release()
            await cleanupEphemeralSession(createdSessionId)
            return { ok: false, reason: 'failed', detail: 'agent not bound' }
          }
        }
        const events = binding.events
        const startIndex = events ? events.getSnapshot().entries.length : 0

        const completion = new Promise<DocsAiResult>((resolve) => {
          let settled = false
          let lastChunk = ''
          let unsub: (() => void) | undefined

          const done = (result: DocsAiResult): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            unsub?.()
            request.signal.removeEventListener('abort', onAbort)
            resolve(result)
          }

          const onAbort = (): void => {
            void binding.session.cancel?.()
            done({ ok: false, reason: 'aborted' })
          }

          const timer = setTimeout(() => {
            void binding.session.cancel?.()
            done(lastChunk.trim() !== '' ? { ok: true, text: lastChunk.trim() } : { ok: false, reason: 'failed', detail: 'timeout' })
          }, AI_TURN_TIMEOUT_MS)

          request.signal.addEventListener('abort', onAbort, { once: true })

          const inspect = (): void => {
            if (!events) return
            const snap = extractStreamText(events.getSnapshot().entries, startIndex)
            if (snap.text !== '' && snap.text !== lastChunk) {
              lastChunk = snap.text
              request.onChunk?.(snap.text)
            }
            if (snap.finished) {
              if (snap.error !== undefined) {
                done({
                  ok: false,
                  reason: classifyErrorReason(snap.error.code, snap.error.message),
                  ...(snap.error.message === undefined ? {} : { detail: snap.error.message }),
                })
              } else if (snap.text.trim() !== '') {
                done({ ok: true, text: snap.text.trim() })
              } else {
                done({ ok: false, reason: 'unconfigured' })
              }
            }
          }

          if (events) {
            unsub = events.subscribe(inspect)
          }

          void binding.session.prompt([{ type: 'text', text: prompt }], 'queue', request.signal).then((res) => {
            if (!res.ok) {
              done({
                ok: false,
                reason: classifyErrorReason(res.error?.code, res.error?.message),
                ...(res.error?.message === undefined ? {} : { detail: res.error.message }),
              })
            } else {
              inspect()
            }
          }).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            done({ ok: false, reason: classifyErrorReason(undefined, msg), detail: msg })
          })
        })

        try {
          return await completion
        } finally {
          ref.release()
          await cleanupEphemeralSession(createdSessionId)
        }
      } catch (err: unknown) {
        ref?.release()
        await cleanupEphemeralSession(createdSessionId)
        if (isAborted()) return { ok: false, reason: 'aborted' }
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false, reason: classifyErrorReason(undefined, msg), detail: msg }
      }
    }

    // Secondary path: Knowledge Q&A remote when sessions service is not mounted
    const knowledge = typeof ctx.get === 'function'
      ? (kit.optionalService(ctx, 'remote.knowledgePage') as MinimalKnowledgePort | undefined)
      : undefined
    if (knowledge !== undefined && typeof knowledge.ask === 'function') {
      try {
        const res = await knowledge.ask({ question: prompt.slice(0, 1000) }, request.signal)
        if (isAborted()) return { ok: false, reason: 'aborted' }
        if (res.ok && res.value?.answer && res.value.answer.trim() !== '') {
          request.onChunk?.(res.value.answer.trim())
          return { ok: true, text: res.value.answer.trim() }
        }
        return {
          ok: false,
          reason: classifyErrorReason(res.error?.code, res.error?.message),
          ...(res.error?.message === undefined ? {} : { detail: res.error.message }),
        }
      } catch (err: unknown) {
        if (isAborted()) return { ok: false, reason: 'aborted' }
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false, reason: classifyErrorReason(undefined, msg), detail: msg }
      }
    }

    return { ok: false, reason: 'unconfigured' }
  }
}
