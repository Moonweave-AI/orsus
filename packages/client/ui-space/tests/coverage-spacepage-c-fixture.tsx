/** Shared SpacePage mount for the coverage-spacepage-c specs: a SQLite-backed Store and throwing defaults for unrelated props. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

export type Props = Parameters<typeof SpacePage>[0]
type Host = Awaited<ReturnType<typeof api>>

const closers: (() => Promise<void>)[] = []

/** Dispose every fixture created since the last call; run from afterEach. */
export async function disposeFixtures(): Promise<void> {
  for (const close of closers.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
}

/**
 * Translate with the English catalog.
 * @param key - catalog key.
 * @param values - placeholder values.
 * @returns the localized text.
 */
export function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

/**
 * Create a Space through the real Store and expose a mount for SpacePage.
 * @param extra - prop overrides for the page.
 * @returns the host, store, ids and a render function.
 */
export async function fixture(extra: Partial<Props> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-spacepage-c-'))
  vi.stubEnv('DSH_HOME', home)
  const host: Host = await api()
  closers.push(async () => { await host.dispose(); await rm(home, { recursive: true, force: true }) })
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Coverage')
  const spaceId = store.getSnapshot().spaceId!
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {}, useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions: createSpaceActions(store), t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  return { host, store, spaceId, props, actions: props.actions, mount: () => render(<SpacePage {...props} />) }
}

/**
 * Props whose observable screen is rewritten by `patch`, to drive states the host would only produce under failure.
 * @param props - fixture props.
 * @param patch - pure transformation of the current screen.
 * @returns props reading the patched screen.
 */
export function patched(props: Props, patch: (screen: SpaceScreen) => SpaceScreen): Props {
  return { ...props, useSpace: selector => props.useSpace(screen => selector(patch(screen))) }
}
