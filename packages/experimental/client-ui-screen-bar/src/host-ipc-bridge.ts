/**
 * Host-side IPC bridge connecting Electron Main (`DesktopScreenShell`) to `ctx.screenSession`,
 * `ScreenVoiceStreamBridge` (`ctx.speechToText.openStream`), `cua/activity` overlay events,
 * approval resolution, and Settings shortcut/first-use events.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/host-ipc-bridge
 */

import type { Context } from '@moonweaveai/cordis'
import { ScreenVoiceStreamBridge, type ScreenBarSpeechServiceFacade } from './voice-bridge.ts'
import type { ScreenBarVoiceEvent } from './types.ts'

/** Minimal Node child-process IPC seam accepted by {@link DesktopScreenHostBridge}. */
export interface HostScreenIpcChannel {
  send(message: unknown, callback?: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): void
  off(event: 'message', listener: (message: unknown) => void): void
}

/** Options for {@link DesktopScreenHostBridge}. */
export interface DesktopScreenHostBridgeOptions {
  /** Optional injectable IPC channel; defaults to Node's `process` when running as a forked Desktop Host. */
  readonly channel?: HostScreenIpcChannel | undefined
  /** Default agent name displayed in the floating bar when no resident name is active. */
  readonly defaultAgentName?: string | undefined
}

interface ScreenSessionSnapshotLike {
  readonly id: string
  readonly session: string
  readonly state: { readonly kind: string; readonly [key: string]: unknown }
  readonly hidden: boolean
  readonly stopHint?: boolean
}

interface ScreenSessionServiceLike {
  displayProvider?(): unknown
  registerDisplayProvider?(provider: unknown): () => void
  resolve(request: Record<string, unknown>): unknown
  open(spec: unknown, actor: { readonly kind: 'human'; readonly id: string }): Promise<{ readonly id: string; readonly session: string }>
  list(): readonly ScreenSessionSnapshotLike[]
  findBySession?(sessionId: string): ScreenSessionSnapshotLike | undefined
  startWorking(id: string, step?: { readonly label: string; readonly detail?: string }): void
  updateStep?(id: string, step: { readonly label: string; readonly detail?: string }): void
  clearTeachingMarks?(id: string): void
  pin(id: string, pinned: boolean): void
  setHidden(id: string, hidden: boolean): void
  escPress(id: string, actor?: { readonly kind: 'human'; readonly id: string }): Promise<string>
  resolveReview?(id: string, approvalId: string, outcome: { readonly decision: 'allow' | 'deny' }): void
  stop(id: string, actor: { readonly kind: 'human'; readonly id: string }, reason: { readonly kind: 'user' }): Promise<void>
  close(id: string): Promise<void>
}

interface SessionPromptHandleLike {
  prompt?(parts: readonly { readonly type: 'text'; readonly text: string }[], mode?: string): Promise<unknown> | unknown
  abort?(): Promise<void> | void
}

interface SessionsServiceLike {
  get?(sessionId: string): SessionPromptHandleLike | undefined
  list?(): readonly { readonly id: string }[]
}

interface ApprovalResolverLike {
  decide?(requestId: string, outcome: { readonly decision: 'allow' | 'deny' }): Promise<unknown> | unknown
  resolve?(requestId: string, outcome: { readonly decision: 'allow' | 'deny' }): Promise<unknown> | unknown
}

interface DynamicEventBus {
  on(name: string, listener: (payload: unknown) => void): () => void
  emit(name: string, payload: unknown): void
}

const HUMAN_ACTOR = { kind: 'human' as const, id: '$local' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultProcessChannel(): HostScreenIpcChannel | undefined {
  if (typeof process.send !== 'function') return undefined
  return {
    send: (message, callback) => process.send?.(message, undefined, undefined, callback) ?? false,
    on: (event, listener) => { process.on(event, listener) },
    off: (event, listener) => { process.off(event, listener) },
  }
}

function createFallbackDisplayProvider(): Record<string, unknown> {
  const primary = {
    id: 'display-primary',
    name: 'Primary Display',
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    scaleFactor: 2,
    primary: true,
  }
  return {
    name: 'desktop-screen-fallback',
    listDisplays: () => [primary],
    displayUnderPointer: () => primary,
    capture: () => Promise.resolve({
      displayId: primary.id,
      mimeType: 'image/jpeg',
      data: '',
      width: primary.bounds.width,
      height: primary.bounds.height,
      scaleFactor: primary.scaleFactor,
    }),
    dispatchInput: () => Promise.resolve({ delivered: false, tier: 'tier3', verified: false }),
  }
}

function overlayKindFromMethod(method: unknown): 'move' | 'click' | 'type' | 'drag' | 'scroll' | 'annotate' | 'idle' {
  if (typeof method !== 'string') return 'idle'
  const lower = method.toLowerCase()
  if (lower.includes('click')) return 'click'
  if (lower.includes('type') || lower.includes('key') || lower.includes('paste')) return 'type'
  if (lower.includes('drag')) return 'drag'
  if (lower.includes('scroll')) return 'scroll'
  if (lower.includes('annotate') || lower.includes('teach')) return 'annotate'
  if (lower.includes('move') || lower.includes('hover')) return 'move'
  return 'idle'
}

/**
 * Bidirectional Host-side bridge translating Electron Main `screen.*` IPC messages into
 * `ctx.screenSession` + `ScreenVoiceStreamBridge` operations and forwarding Host state,
 * `cua/activity` overlays, and Settings changes back to Electron Main.
 */
export class DesktopScreenHostBridge {
  private readonly channel: HostScreenIpcChannel | undefined
  private readonly defaultAgentName: string
  private readonly onMessageBound: (message: unknown) => void
  private readonly cleanups: Array<() => void> = []
  private readonly closingSessionIds = new Set<string>()
  private voiceBridge: ScreenVoiceStreamBridge | undefined
  private fallbackProviderDisposer: (() => void) | undefined
  private disposed = false

  /**
   * @param ctx - Host Cordis context owning optional `screenSession`, `sessions`, `speechToText`, and `approval`.
   * @param options - Optional injectable IPC channel and default agent name.
   */
  constructor(
    private readonly ctx: Context,
    options: DesktopScreenHostBridgeOptions = {},
  ) {
    this.channel = options.channel ?? defaultProcessChannel()
    this.defaultAgentName = options.defaultAgentName ?? 'Orsus'
    this.onMessageBound = (message: unknown) => {
      void this.handleIncoming(message).catch((error: unknown) => {
        this.ctx.logger.warn('screen host bridge: failed handling desktop message', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }
    if (this.channel !== undefined) {
      this.channel.on('message', this.onMessageBound)
      this.mountHostSubscriptions()
    }
  }

  /** Whether an active Main-Host IPC channel is attached. */
  get connected(): boolean {
    return !this.disposed && this.channel !== undefined
  }

  /** Detach all IPC and Cordis listeners and stop any active voice recognition stream. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.channel?.off('message', this.onMessageBound)
    for (const cleanup of this.cleanups.reverse()) cleanup()
    this.cleanups.length = 0
    this.fallbackProviderDisposer?.()
    this.fallbackProviderDisposer = undefined
    const voice = this.voiceBridge
    this.voiceBridge = undefined
    if (voice !== undefined) {
      await voice.dispose()
    }
  }

  private mountHostSubscriptions(): void {
    const rootBus = this.ctx.root as Context & DynamicEventBus
    this.cleanups.push(rootBus.on('screen/state', (raw) => {
      if (this.disposed || !isRecord(raw) || !isRecord(raw.state)) return
      if (typeof raw.id === 'string' && this.closingSessionIds.has(raw.id)) return
      const kind = raw.state.kind
      if (typeof kind !== 'string') return
      const hidden = raw.hidden === true
      const stopHint = raw.stopHint === true
      const sessionId = typeof raw.session === 'string' ? raw.session : undefined
      this.send({
        type: 'screen.state',
        ...(sessionId === undefined ? {} : { sessionId }),
        state: raw.state,
        barVisible: !hidden && kind !== 'idle',
        orbMode: hidden,
        agentName: this.defaultAgentName,
        ...(stopHint ? { stopHint: true } : {}),
      })
    }))

    this.cleanups.push(rootBus.on('cua/activity', (raw) => {
      if (this.disposed || !isRecord(raw)) return
      const kind = overlayKindFromMethod(raw.method)
      const hasPoint = typeof raw.x === 'number' && Number.isFinite(raw.x)
        && typeof raw.y === 'number' && Number.isFinite(raw.y)
      const label = typeof raw.targetLabel === 'string' && raw.targetLabel.trim() !== ''
        ? raw.targetLabel.trim()
        : typeof raw.method === 'string' ? raw.method : undefined
      const agentName = typeof raw.agentName === 'string' && raw.agentName.trim() !== ''
        ? raw.agentName.trim()
        : undefined
      const agentColor = typeof raw.agentColor === 'string' && raw.agentColor.trim() !== ''
        ? raw.agentColor.trim()
        : undefined
      const bounds = isRecord(raw.targetBounds)
        && typeof raw.targetBounds.x === 'number'
        && typeof raw.targetBounds.y === 'number'
        && typeof raw.targetBounds.width === 'number'
        && typeof raw.targetBounds.height === 'number'
        ? {
          x: raw.targetBounds.x,
          y: raw.targetBounds.y,
          width: raw.targetBounds.width,
          height: raw.targetBounds.height,
        }
        : undefined
      this.send({
        type: 'screen.overlay',
        activity: {
          kind,
          ...(hasPoint ? { point: { x: raw.x as number, y: raw.y as number } } : {}),
          ...(bounds === undefined ? {} : { bounds }),
          ...(label === undefined ? {} : { label }),
          ...(agentName === undefined ? {} : { agentName }),
          ...(agentColor === undefined ? {} : { agentColor }),
        },
      })
      const screenSession = this.resolveScreenSession()
      const active = screenSession?.list()[0]
      if (active !== undefined && active.state.kind === 'working' && label !== undefined) {
        screenSession?.updateStep?.(active.id, { label })
      }
    }))

    this.cleanups.push(rootBus.on('screen/first-use-reset', () => {
      if (this.disposed) return
      this.send({ type: 'screen.first-use.reset' })
    }))

    this.cleanups.push(rootBus.on('screen/shortcut-configure', (raw) => {
      if (this.disposed || !isRecord(raw) || typeof raw.accelerator !== 'string') return
      this.send({
        type: 'screen.shortcut.configure',
        accelerator: raw.accelerator,
      })
    }))
  }

  private async handleIncoming(message: unknown): Promise<void> {
    if (this.disposed || !isRecord(message) || typeof message.type !== 'string') return
    switch (message.type) {
      case 'screen.shortcut':
        await this.handleShortcut(message)
        return
      case 'screen.command':
        if (isRecord(message.command)) await this.handleCommand(message.command)
        return
      case 'screen.audio':
        if (typeof message.dataBase64 === 'string' && message.dataBase64.length > 0) {
          this.handleAudioBase64(message.dataBase64)
        }
        return
      case 'screen.shortcut.status':
        if (isRecord(message.status)) {
          const rootBus = this.ctx.root as Context & DynamicEventBus
          rootBus.emit('screen/shortcut-status', message.status)
        }
        return
      default:
        return
    }
  }

  private async handleShortcut(message: Record<string, unknown>): Promise<void> {
    const screenSession = this.resolveScreenSession()
    if (screenSession === undefined) return
    const active = this.findLiveSession(screenSession)
    if (message.id === 'toggle-bar') {
      if (active === undefined) {
        await this.openOrReuseSession(screenSession, undefined)
      } else {
        const nextHidden = !active.hidden
        screenSession.setHidden(active.id, nextHidden)
        this.send({
          type: 'screen.state',
          sessionId: active.session,
          state: active.state,
          barVisible: !nextHidden,
          orbMode: nextHidden,
          agentName: this.defaultAgentName,
        })
      }
      return
    }
    if (message.id === 'escape' && active !== undefined) {
      const outcome: unknown = await screenSession.escPress(active.id, HUMAN_ACTOR)
      const isHint = outcome === 'hint' || (isRecord(outcome) && outcome.kind === 'hint')
      if (isHint) {
        this.send({
          type: 'screen.state',
          sessionId: active.session,
          state: active.state,
          barVisible: true,
          stopHint: true,
          agentName: this.defaultAgentName,
        })
      }
    }
  }

  private async handleCommand(command: Record<string, unknown>): Promise<void> {
    const action = command.action
    if (typeof action !== 'string') return
    const screenSession = this.resolveScreenSession()
    const active = screenSession?.list()[0]

    switch (action) {
      case 'open':
      case 'show': {
        if (screenSession === undefined) return
        const requestedSession = typeof command.sessionId === 'string' ? command.sessionId : undefined
        const target = await this.openOrReuseSession(screenSession, requestedSession)
        if (target !== undefined) {
          screenSession.setHidden(target.id, false)
          this.send({
            type: 'screen.state',
            sessionId: target.session,
            state: target.state,
            barVisible: true,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
        }
        return
      }
      case 'hide': {
        if (screenSession === undefined || active === undefined) return
        if (active.state.kind === 'ready' || active.state.kind === 'finished') {
          await this.closeSessionQuietly(screenSession, active.id)
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
        } else {
          screenSession.setHidden(active.id, true)
          this.send({
            type: 'screen.state',
            sessionId: active.session,
            state: active.state,
            barVisible: false,
            orbMode: true,
            agentName: this.defaultAgentName,
          })
        }
        return
      }
      case 'send': {
        if (screenSession === undefined || typeof command.text !== 'string') return
        const text = command.text.trim()
        if (text.length === 0) return
        const live = this.findLiveSession(screenSession)
        const target = live ?? await this.openOrReuseSession(screenSession, undefined)
        if (target === undefined) return
        const wasWorking = target.state.kind === 'working'
        if (!wasWorking) {
          screenSession.startWorking(target.id, { label: text })
        }
        const sessions = this.resolveSessions()
        const sessionHandle = sessions?.get?.(target.session)
        if (sessionHandle?.prompt !== undefined) {
          void Promise.resolve(sessionHandle.prompt([{ type: 'text', text }], wasWorking ? 'steer' : 'queue')).catch((error: unknown) => {
            this.ctx.logger.warn('screen host bridge: prompt dispatch failed', {
              error: error instanceof Error ? error.message : String(error),
            })
          })
        }
        return
      }
      case 'pin': {
        if (screenSession === undefined || active === undefined || typeof command.pinned !== 'boolean') return
        screenSession.pin(active.id, command.pinned)
        return
      }
      case 'stop': {
        if (screenSession === undefined || active === undefined) {
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
          return
        }
        const sessionHandle = this.resolveSessions()?.get?.(active.session)
        if (sessionHandle?.abort !== undefined) {
          void Promise.resolve(sessionHandle.abort()).catch(() => undefined)
        }
        if (active.state.kind === 'ready' || active.hidden) {
          await this.closeSessionQuietly(screenSession, active.id)
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
          return
        }
        await screenSession.stop(active.id, HUMAN_ACTOR, { kind: 'user' })
        return
      }
      case 'newTask': {
        if (screenSession === undefined) return
        if (active !== undefined) {
          if (active.state.kind === 'teaching') {
            screenSession.clearTeachingMarks?.(active.id)
            return
          }
          await this.closeSessionQuietly(screenSession, active.id)
        }
        await this.openOrReuseSession(screenSession, undefined)
        return
      }
      case 'approve':
      case 'deny': {
        if (typeof command.approvalId !== 'string' || command.approvalId.length === 0) return
        const decision = action === 'approve' ? 'allow' as const : 'deny' as const
        const approvalService = this.resolveApproval()
        if (approvalService?.decide !== undefined) {
          await Promise.resolve(approvalService.decide(command.approvalId, { decision }))
        } else if (approvalService?.resolve !== undefined) {
          await Promise.resolve(approvalService.resolve(command.approvalId, { decision }))
        }
        if (screenSession !== undefined && active !== undefined && active.state.kind === 'review') {
          screenSession.resolveReview?.(active.id, command.approvalId, { decision })
        }
        return
      }
      case 'openConversation': {
        const sessionId = typeof command.sessionId === 'string' ? command.sessionId : active?.session
        if (screenSession !== undefined && active !== undefined) {
          if (active.state.kind === 'ready' || active.state.kind === 'finished') {
            await this.closeSessionQuietly(screenSession, active.id)
            this.send({
              type: 'screen.state',
              state: { kind: 'idle' },
              barVisible: false,
              orbMode: false,
              agentName: this.defaultAgentName,
            })
          } else {
            screenSession.setHidden(active.id, true)
            this.send({
              type: 'screen.state',
              sessionId: active.session,
              state: active.state,
              barVisible: false,
              orbMode: true,
              agentName: this.defaultAgentName,
            })
          }
        }
        this.send({
          type: 'screen.open-conversation',
          ...(sessionId === undefined ? {} : { sessionId }),
        })
        return
      }
      default:
        return
    }
  }

  private handleAudioBase64(dataBase64: string): void {
    const speech = this.resolveSpeechToText()
    if (speech === undefined) return
    if (this.voiceBridge === undefined) {
      this.voiceBridge = new ScreenVoiceStreamBridge({
        speechToText: speech,
        onVoiceEvent: (event: ScreenBarVoiceEvent) => {
          this.send({ type: 'screen.voice', event })
        },
      })
    }
    const bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'))
    this.voiceBridge.pushPacket(bytes)
  }

  private findLiveSession(
    screenSession: ScreenSessionServiceLike,
    preferredSessionId?: string,
  ): ScreenSessionSnapshotLike | undefined {
    const preferred = preferredSessionId === undefined ? undefined : screenSession.findBySession?.(preferredSessionId)
    if (preferred !== undefined && preferred.state.kind !== 'finished') return preferred
    return screenSession.list().find(item => item.state.kind !== 'finished')
  }

  private async closeSessionQuietly(screenSession: ScreenSessionServiceLike, id: string): Promise<void> {
    this.closingSessionIds.add(id)
    try {
      await screenSession.close(id)
    } finally {
      this.closingSessionIds.delete(id)
    }
  }

  private async openOrReuseSession(
    screenSession: ScreenSessionServiceLike,
    preferredSessionId: string | undefined,
  ): Promise<ScreenSessionSnapshotLike | undefined> {
    const existing = preferredSessionId !== undefined
      ? screenSession.findBySession?.(preferredSessionId) ?? screenSession.list()[0]
      : screenSession.list()[0]
    if (existing !== undefined) {
      if (existing.state.kind !== 'finished') return existing
      await this.closeSessionQuietly(screenSession, existing.id)
    }
    if (screenSession.displayProvider?.() === undefined && screenSession.registerDisplayProvider !== undefined) {
      this.fallbackProviderDisposer?.()
      this.fallbackProviderDisposer = screenSession.registerDisplayProvider(createFallbackDisplayProvider())
    }
    const request: Record<string, unknown> = preferredSessionId === undefined ? {} : { session: preferredSessionId }
    const spec = screenSession.resolve(request)
    const opened = await screenSession.open(spec, HUMAN_ACTOR)
    return screenSession.list().find(item => item.id === opened.id) ?? {
      id: opened.id,
      session: opened.session,
      state: { kind: 'ready' },
      hidden: false,
    }
  }

  private send(message: unknown): void {
    if (this.disposed || this.channel === undefined) return
    this.channel.send(message, (error) => {
      if (error !== null && !this.disposed) {
        this.ctx.logger.warn('screen host bridge: IPC send failed', { error: error.message })
      }
    })
  }

  private resolveScreenSession(): ScreenSessionServiceLike | undefined {
    const candidate: unknown = this.ctx.get('screenSession' as string)
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const service = candidate as Partial<ScreenSessionServiceLike>
    if (typeof service.resolve !== 'function' || typeof service.open !== 'function' || typeof service.list !== 'function') {
      return undefined
    }
    return service as ScreenSessionServiceLike
  }

  private resolveSessions(): SessionsServiceLike | undefined {
    const candidate: unknown = this.ctx.get('sessions' as string)
    return typeof candidate === 'object' && candidate !== null ? candidate as SessionsServiceLike : undefined
  }

  private resolveSpeechToText(): ScreenBarSpeechServiceFacade | undefined {
    const candidate: unknown = this.ctx.get('speechToText' as string)
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const service = candidate as Partial<ScreenBarSpeechServiceFacade>
    if (typeof service.resolveStream !== 'function' || typeof service.openStream !== 'function') return undefined
    return service as ScreenBarSpeechServiceFacade
  }

  private resolveApproval(): ApprovalResolverLike | undefined {
    const candidate: unknown = this.ctx.get('approval' as string)
    return typeof candidate === 'object' && candidate !== null ? candidate as ApprovalResolverLike : undefined
  }
}
