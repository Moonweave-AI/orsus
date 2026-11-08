/** Native project-file actions run only after a deliberate gesture and keep the current preview mounted. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'

/**
 * Offer explicit native actions when the serving Host reports that capability.
 * @param props - Host availability, current source operation and localized copy.
 * @returns open/reveal buttons or a visible desktop-unavailable explanation.
 */
export function ProjectFileOpen({ available, open, t }: {
  readonly available: boolean
  readonly open: (action: 'open' | 'reveal', signal: AbortSignal) => Promise<void>
  readonly t: SpaceTranslate
}) {
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => () => { active.current?.abort() }, [])
  const run = (action: 'open' | 'reveal'): void => {
    if (active.current !== null) return
    const abort = new AbortController()
    active.current = abort
    setBusy(true)
    void open(action, abort.signal).finally(() => {
      if (active.current === abort) active.current = null
      if (!abort.signal.aborted) setBusy(false)
    })
  }
  return available ? <>
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => { run('open') }}>{t('project.fileSystemOpen')}</Button>
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => { run('reveal') }}>{t('project.fileSystemReveal')}</Button>
  </> : <span>{t('project.fileSystemUnavailable')}</span>
}
