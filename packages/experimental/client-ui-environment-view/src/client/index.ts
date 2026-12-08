/** Browser entry of the Environment tab: live browser or desktop view of the Session's environment with takeover. */
import type { Context } from '@moonweaveai/cordis'
import remote from '@moonweaveai/orsus-experimental-client-ui-environment-view/remote'
import sshProfilesRemote from '@moonweaveai/orsus-experimental-environment-ssh/remote'
import { mountEnvironmentView } from './mount.ts'

export { inject, ENVIRONMENT_KIND, ENVIRONMENT_ID, type EnvironmentViewOpener } from './mount.ts'
export type { EnvironmentViewKey } from './locales.ts'
export type { EnvironmentTabInjected, EnvironmentTabProps } from './EnvironmentTab.tsx'
export {
  EnvironmentTargetPill,
  type EnvironmentTargetPillInjected,
  type EnvironmentTargetPillProps,
} from './EnvironmentTargetPill.tsx'
export { VirtualCursorOverlay, type VirtualCursorLabels, type VirtualCursorOverlayProps } from './VirtualCursorOverlay.tsx'
export { SshProfileModal, type SshProfileModalProps } from './SshProfileModal.tsx'
export {
  parseSshCommandString,
  resolveSshProfilesRemote,
  type ParsedSshCommand,
  type SshBrowseDirectoriesInput,
  type SshBrowseDirectoriesResult,
  type SshProfileImportResult,
  type SshProfileInput,
  type SshProfileItem,
  type SshProfileTestResult,
  type SshProfilesRemote,
  type SshRemoteDirectoryEntry,
} from './ssh-profiles.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap { environmentView: import('./locales.ts').EnvironmentViewKey }
}

/**
 * Mount the Environment tab and its Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer withdrawing the tab and the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmountSsh = await ctx.remote.$mount(sshProfilesRemote)
  try {
    const unmountView = await mountEnvironmentView(ctx, remote)
    return async () => {
      await unmountView()
      await unmountSsh()
    }
  } catch (error) {
    await unmountSsh()
    throw error
  }
}
