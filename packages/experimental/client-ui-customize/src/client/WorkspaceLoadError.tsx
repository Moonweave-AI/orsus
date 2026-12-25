/**
 * Workspace connection error state shared by the Plugins and Automations pages.
 */
import type { ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from './locales.ts'

const { ErrorState } = kit

/**
 * Render the workspace load failure state with a retry button.
 * @param props - translator and reload callback.
 * @returns the error state element.
 */
export function WorkspaceLoadError({
  t,
  onRetry,
}: {
  readonly t: CustomizeT
  readonly onRetry: () => void
}): ReactNode {
  return (
    <ErrorState
      illustration="offline"
      title={t('couldNotLoadCustomize')}
      desc={t('theConnectionToTheWorkspace')}
      retryLabel={t('retry')}
      onRetry={onRetry}
    />
  )
}
