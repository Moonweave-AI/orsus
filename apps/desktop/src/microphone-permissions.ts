/** Microphone access belongs to the primary application frame, the optional screen bar frame, and the operating system. */
import { systemPreferences, type Session, type WebContents } from 'electron'

/** Media access status reported by Electron's macOS `systemPreferences.getMediaAccessStatus`. */
export type MacOSMediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'

/** Narrow `systemPreferences` contract reused by microphone and screen permission probes. */
export interface MacOSMicrophonePreferences {
  getMediaAccessStatus(mediaType: 'microphone'): MacOSMediaAccessStatus
  askForMediaAccess(mediaType: 'microphone'): Promise<boolean>
}

function ownedAudioFrame(url: string, hostname: 'app' | 'screen-bar'): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'orsus-app:' && parsed.hostname === hostname
  } catch (_error) { return false /* Invalid frame URLs cannot request microphone access. */ }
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
 * Handle microphone requests from the owned application window (and optional screen bar window);
 * other permissions retain Electron's defaults.
 * @param session - Application's browser session.
 * @param primary - Current primary window contents, absent while no window is open.
 * @param screenBar - Optional screen bar window contents permitted to capture audio on `orsus-app://screen-bar`.
 */
export function installMicrophonePermissions(
  session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>,
  primary: () => WebContents | undefined,
  screenBar?: () => WebContents | undefined,
): void {
  const isOwnedAudioSender = (contents: WebContents | null, url: string): boolean => {
    if (contents === null) return false
    if (contents === primary() && ownedAudioFrame(url, 'app')) return true
    if (screenBar !== undefined && contents === screenBar() && ownedAudioFrame(url, 'screen-bar')) return true
    return false
  }
  session.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (permission !== 'media') return true
    return isOwnedAudioSender(contents, origin) && details.isMainFrame
      && details.mediaType === 'audio'
      && (process.platform !== 'darwin' || readMacOSMicrophonePermissionStatus() === 'granted')
  })
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') { callback(true); return }
    const allowed = isOwnedAudioSender(contents, details.requestingUrl) && details.isMainFrame
      && 'mediaTypes' in details && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio'
    if (!allowed) { callback(false); return }
    if (process.platform !== 'darwin') { callback(true); return }
    void requestMacOSMicrophonePermission().then(callback, () => { callback(false) })
  })
}
