/** The person's sentence and next step for each state in which this computer's screen cannot be shown. */
import type { HostDesktopStatusCode } from '../types.ts'
import type { EnvironmentViewKey } from './locales.ts'

/** Locale key of the notice for every status other than ready. */
export const HOST_DESKTOP_NOTICES = {
  HOST_SCREEN_UNAVAILABLE: 'dockSize.hostUnavailable',
  HOST_SCREEN_PERMISSION_REQUIRED: 'dockSize.hostPermissionRequired',
  HOST_SCREEN_LOCKED: 'dockSize.hostLocked',
  HOST_SCREEN_LOCK_UNKNOWN: 'dockSize.hostLockUnknown',
  HOST_SCREEN_NO_DISPLAY: 'dockSize.hostNoDisplay',
  HOST_SCREEN_UNSUPPORTED: 'dockSize.hostUnsupported',
  HOST_SCREEN_SHARING_DECLINED: 'dockSize.hostSharingDeclined',
  HOST_SCREEN_HELPER_UNAVAILABLE: 'dockSize.hostHelperUnavailable',
  HOST_SCREEN_HELPER_TIMEOUT: 'dockSize.hostHelperTimeout',
} as const satisfies Record<Exclude<HostDesktopStatusCode, 'HOST_SCREEN_READY'>, EnvironmentViewKey>
