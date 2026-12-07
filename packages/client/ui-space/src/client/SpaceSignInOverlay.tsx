/** Sign-in dialog for the active Space, opened from pages outside the Space panel. */
import type { ReactNode } from 'react'
import type { InjectFace, HostObservable, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { SpaceJoin } from './SpaceJoin.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions, SpaceScreenStore } from './store.ts'

/** Values the sign-in overlay receives. */
export type SpaceSignInInjected = InjectFace<{
  t: SpaceTranslate
  actions: SpaceActions
  startSso: ((spaceId: string) => Promise<void>) | undefined
  close: () => void
  hooks: {
    space: { getSnapshot: SpaceScreenStore['getSnapshot']; subscribe: SpaceScreenStore['subscribe'] }
    signInOpen: HostObservable<boolean>
  }
}>

/**
 * Show the member sign-in dialog while it is requested.
 * @param props - Space screen, sign-in commands, and dismissal.
 * @returns the dialog, or nothing while closed.
 */
export function SpaceSignInOverlay({ t, actions, startSso, close, useSpace, useSignInOpen, useResource }:
Pick<PropsRuntime<'shell.overlay'>, 'useResource'> & SpaceSignInInjected): ReactNode {
  const open = useSignInOpen(value => value)
  const screen = useSpace(value => value)
  if (!open) return null
  return <SpaceJoin store={actions} t={t} spaceId={screen.spaceId}
    spaceTitle={screen.spaces.find(space => space.id === screen.spaceId)?.title ?? t('space.label')}
    startSso={startSso} useResource={useResource} error={screen.error} onClose={close} onFinish={close} />
}
