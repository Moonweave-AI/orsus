/** Microphone access belongs to the primary application frame, the optional screen bar frame, and the operating system. */
import { systemPreferences, type Session, type WebContents } from 'electron'

/** Media access status reported by Electron's macOS and Windows `systemPreferences.getMediaAccessStatus`. */
export type MacOSMediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'

/** Narrow `systemPreferences` contract reused by Windows and macOS microphone probes. */
export interface DesktopMicrophoneStatusPreferences {
  getMediaAccessStatus(mediaType: 'microphone'): MacOSMediaAccessStatus
}

/** Narrow `systemPreferences` contract reused by macOS microphone and screen permission prompts. */
export interface MacOSMicrophonePreferences extends DesktopMicrophoneStatusPreferences {
  askForMediaAccess(mediaType: 'microphone'): Promise<boolean>
}

function ownedAudioFrame(url: string, hostname: 'app' | 'screen-bar'): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'orsus-app:' || parsed.hostname !== hostname) return false
    if (hostname === 'screen-bar') {
      return parsed.pathname === '' || parsed.pathname === '/' || parsed.pathname === '/index.html'
    }
    return true
  } catch (_error) { return false /* Invalid frame URLs cannot request microphone access. */ }
}

/**
 * Read the current OS microphone authorization status without prompting the user (macOS and Windows).
 * @param preferences - Electron `systemPreferences` facade, defaulting to the live module.
 * @returns Normalized OS microphone access status, or `'unknown'` when the facade cannot report it.
 */
export function readMicrophonePermissionStatus(
  preferences: Partial<DesktopMicrophoneStatusPreferences> = systemPreferences,
): MacOSMediaAccessStatus {
  if (typeof preferences.getMediaAccessStatus !== 'function') return 'unknown'
  try {
    return preferences.getMediaAccessStatus('microphone')
  } catch (_error) {
    // Degrade unexpected OS query failures to unknown rather than crashing permission probes.
    return 'unknown'
  }
}

/**
 * Read the current macOS microphone authorization status without prompting the user.
 * @param preferences - Electron `systemPreferences` facade, defaulting to the live module.
 * @returns Normalized macOS microphone access status.
 */
export function readMacOSMicrophonePermissionStatus(
  preferences: Pick<MacOSMicrophonePreferences, 'getMediaAccessStatus'> = systemPreferences,
): MacOSMediaAccessStatus {
  return preferences.getMediaAccessStatus('microphone')
}

/**
 * Request macOS microphone authorization from the operating system.
 * @param preferences - Electron `systemPreferences` facade, defaulting to the live module.
 * @returns Whether macOS granted microphone access.
 */
export function requestMacOSMicrophonePermission(
  preferences: Pick<MacOSMicrophonePreferences, 'askForMediaAccess'> = systemPreferences,
): Promise<boolean> {
  return preferences.askForMediaAccess('microphone')
}

/**
 * Handle microphone requests from the owned application window and optional screen bar window.
 * For the screen bar window, permits audio on the bar page (`orsus-app://screen-bar/index.html`) and nothing else;
 * for the primary application window, non-media permissions retain Electron's defaults.
 * @param session - Application's browser session.
 * @param primary - Current primary window contents, absent while no window is open.
 * @param screenBar - Optional screen bar window contents permitted to capture audio on `orsus-app://screen-bar`.
 */
export function installMicrophonePermissions(
  session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>,
  primary: () => WebContents | undefined,
  screenBar?: () => WebContents | undefined,
): void {
  const isBarContents = (contents: WebContents | null): boolean =>
    contents !== null && screenBar !== undefined && contents === screenBar()

  const isOwnedBarAudioUrl = (contents: WebContents, url: string): boolean => {
    if (!ownedAudioFrame(url, 'screen-bar')) return false
    const mainFrameUrl = (contents as { readonly mainFrame?: { readonly url?: string } }).mainFrame?.url
    if (typeof mainFrameUrl === 'string' && mainFrameUrl.length > 0) {
      return ownedAudioFrame(mainFrameUrl, 'screen-bar')
    }
    return true
  }

  const isOwnedAudioSender = (contents: WebContents | null, url: string): boolean => {
    if (contents === null) return false
    if (contents === primary() && ownedAudioFrame(url, 'app')) return true
    if (isBarContents(contents) && isOwnedBarAudioUrl(contents, url)) return true
    return false
  }
  session.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (permission !== 'media') return !isBarContents(contents)
    return isOwnedAudioSender(contents, origin) && details.isMainFrame
      && details.mediaType === 'audio'
      && (process.platform !== 'darwin' || readMacOSMicrophonePermissionStatus() === 'granted')
  })
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') { callback(!isBarContents(contents)); return }
    const allowed = isOwnedAudioSender(contents, details.requestingUrl) && details.isMainFrame
      && 'mediaTypes' in details && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio'
    if (!allowed) { callback(false); return }
    if (process.platform !== 'darwin') { callback(true); return }
    void requestMacOSMicrophonePermission().then(callback, () => { callback(false) })
  })
}
