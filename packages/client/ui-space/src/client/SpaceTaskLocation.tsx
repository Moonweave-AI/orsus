/** Authorized task destinations share the page hierarchy used by navigation. */
import { IconFolderOpenOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-api-space-controller/types'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import { spacePagePath } from './page-location.ts'

/**
 * Choose an existing writable parent or the authorized workspace root.
 * @param props - current destination, live authorization catalog, and selection callback.
 * @returns a searchable location picker without creating or moving pages.
 */
export function SpaceTaskLocation({ snapshot, value, onChange, locked = false, t }: {
  readonly snapshot: SpaceSnapshot
  readonly value: string | null
  readonly onChange: (pageId: string | null) => void
  readonly locked?: boolean
  readonly t: SpaceTranslate
}) {
  const allowed = new Set(snapshot.creatableParentPageIds)
  return <SpaceValuePicker t={t} label={t('task.location')} value={value ?? ''} locked={locked}
    options={[
      ...(snapshot.canCreateRoot ? [{ id: '', label: t('task.locationRoot'), icon: <IconFolderOpenOutlineRegular /> }] : []),
      ...snapshot.pages.filter(page => page.lifecycle === 'active' && allowed.has(page.id))
        .map(page => ({ id: page.id, label: spacePagePath(snapshot.pages, page.id), icon: <IconFolderOpenOutlineRegular /> })),
    ]} onSelect={(id) => { onChange(id === '' ? null : id) }} />
}
