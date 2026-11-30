/** Main panel of the Files page. */

import { Files } from './Files.tsx'
import { FilesProvider, type Translate } from './runtime.tsx'

/**
 * Render the workbench with the page translator and kit contexts.
 * @param props.t - translator of the `files` namespace.
 * @returns the page.
 */
export function FilesPage({ t }: { t: Translate }) {
  return <FilesProvider t={t}><Files /></FilesProvider>
}
