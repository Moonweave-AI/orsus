/**
 * Standalone DOM mount entry for the dedicated Electron screen bar window (`orsus-app://screen-bar/`).
 * Subscribes solely to `window.orsusScreenBar` preload API without loading the primary client store.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/bar-entry
 */

import { createRoot, type Root } from 'react-dom/client'
import type { ScreenBarConfigInput, ScreenBarPreloadBridge } from '../types.ts'
import type { ScreenBarLocaleId } from './locales.ts'
import { ScreenBarApp } from './ScreenBarApp.tsx'
import type { ScreenBarPreferencesStore } from './store.ts'

/** Options for {@link mountScreenBarApp}. */
export interface MountScreenBarAppOptions {
  /** Preload bridge; defaults to `window.orsusScreenBar`. */
  readonly bridge?: ScreenBarPreloadBridge
  /** Fallback locale when the Desktop snapshot has no preference. Defaults to the browser language. */
  readonly locale?: ScreenBarLocaleId
  /** Optional validated timing/audio overrides. */
  readonly config?: ScreenBarConfigInput
  /** Optional shared preferences store. */
  readonly preferencesStore?: ScreenBarPreferencesStore
  /** Disable `getUserMedia` capture (for headless DOM tests). */
  readonly disableAudioCapture?: boolean
}

interface ScreenBarWindowGlobal {
  readonly orsusScreenBar?: ScreenBarPreloadBridge
}

function detectLocale(): ScreenBarLocaleId {
  if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

/**
 * Mount the floating screen bar React application into `container`.
 * @param container - Target root DOM element inside `orsus-app://screen-bar/`.
 * @param options - Optional bridge, locale, config, and preferences store overrides.
 * @returns Cleanup disposer unmounting the React tree.
 */
export function mountScreenBarApp(
  container: HTMLElement,
  options: MountScreenBarAppOptions = {},
): () => void {
  const bridge = options.bridge ?? (window as ScreenBarWindowGlobal).orsusScreenBar
  if (bridge === undefined) {
    throw new Error('client-ui-screen-bar: window.orsusScreenBar preload bridge is unavailable')
  }
  const locale = options.locale ?? detectLocale()
  const palette = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : undefined
  const syncTheme = (): void => {
    if (palette !== undefined && typeof document !== 'undefined') {
      document.documentElement.toggleAttribute('data-ds-dark-theme', palette.matches)
    }
  }
  syncTheme()
  palette?.addEventListener?.('change', syncTheme)
  const root: Root = createRoot(container)
  root.render(
    <ScreenBarApp
      bridge={bridge}
      locale={locale}
      {...(options.config === undefined ? {} : { config: options.config })}
      {...(options.preferencesStore === undefined ? {} : { preferencesStore: options.preferencesStore })}
      {...(options.disableAudioCapture === undefined ? {} : { disableAudioCapture: options.disableAudioCapture })}
    />,
  )
  return () => {
    palette?.removeEventListener?.('change', syncTheme)
    root.unmount()
  }
}
