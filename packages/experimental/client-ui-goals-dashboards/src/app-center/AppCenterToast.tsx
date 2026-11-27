/** Save outcome toast hosted in the frame-wide overlay so it survives leaving the Plugins page. */
import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type { AppCenterTranslate } from './model.ts'
import type { AppCenterNotices } from './notices.ts'

/** Props bound from the shared notice holder and the app center dictionary. */
export interface AppCenterToastProps {
  /** Shared notice holder. */
  readonly notices: AppCenterNotices
  /** Translate in the app center namespace. */
  readonly t: AppCenterTranslate
}

/** Hold long enough to read a sentence that names what failed. */
function holdMs(text: string): number {
  return Math.min(8_000, Math.max(3_000, text.length * 80))
}

/**
 * Show the latest save outcome.
 * @param props - the notice holder and the translator.
 * @returns the toast, or nothing when no notice is showing.
 */
export function AppCenterToast({ notices, t }: AppCenterToastProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => notices.subscribe(listener), [notices])
  const notice = useSyncExternalStore(subscribe, () => notices.get())
  if (notice === null) return null
  const text = t(notice.key)
  return (
    <Toast
      key={notice.seq}
      text={text}
      {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningOutlineRegular /> }}
      holdMs={holdMs(text)}
      onDone={notices.dismiss}
    />
  )
}
