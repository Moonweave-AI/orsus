/** Shared hooks and helpers for the conversation screens. */
import { useSyncExternalStore } from 'react'
import { shared } from '../../shared.ts'
import { toast } from '../../ds/index.ts'
import { t } from '../../i18n/index.ts'
import { isRemoteError, store, type Id } from '../../store/index.ts'
import { convCore, ensureConvSeed, getConv, type Conv } from '../../store/domains/conversation.ts'

/** Conversation record for a session (transcript and per-session runtime). */
export function useConv(id: Id | undefined): Conv | undefined {
  ensureConvSeed()
  return useSyncExternalStore(convCore.subscribe, () => (id ? getConv(id) : undefined))
}
/** True while a scripted turn is running for the session. */
export function useLive(id: Id | undefined): boolean {
  return useSyncExternalStore(convCore.subscribe, () => (id ? convCore.live.has(id) : false))
}
/** False when the simulator pretends the Host lacks this optional method. */
export function useHasMethod(method: string): boolean {
  return useSyncExternalStore(shared.sim.subscribe, () => !shared.sim.state.missing.includes(method))
}
export function hasMethod(method: string): boolean { return store.hasMethod(method) }

/** Toast for a failed Remote call using the typed failure kind. */
export function reportError(e: unknown): void {
  if (isRemoteError(e)) {
    const key = e.kind === 'offline' ? 'conv.err.offline' : e.kind === 'forbidden' ? 'conv.err.forbidden' : e.kind === 'conflict' ? 'conv.err.conflict' : e.kind === 'missing' ? 'conv.err.missing' : 'conv.err.generic'
    toast({ title: t('conv.err.title'), body: t(key), tone: 'danger' })
  } else toast({ title: t('conv.err.title'), body: t('conv.err.generic'), tone: 'danger' })
}
export function fmtTokens(n: number): string { return n >= 1_000_000 ? (n / 1_000_000).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 10_000 ? 0 : 1) + 'k' : String(n) }
export function fmtDuration(ms: number): string { return ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` }
/** Display status of a session for chips and tiles. */
export function sessionStatus(s: { status: string }): 'running' | 'needs-you' | 'done' { return s.status === 'running' ? 'running' : s.status === 'needs-you' ? 'needs-you' : 'done' }
