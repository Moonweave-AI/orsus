/** The one right-side sheet that shows a plugin's details over the page. */
import { useId, type ReactNode } from 'react'
import { Button, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { PluginManagerLocaleKey } from './locales.ts'
import type { PackageRow } from './manager-store.ts'
import css from './PluginManagerPage.module.css'

/**
 * Present one plugin's detail with, for a bundle, its declared Host service dependencies.
 * @param props - display name, a bundle's rows, footer commands before Close, detail contents, translator and dismissal.
 * @returns the mounted detail sheet.
 */
export function PluginDetailSheet({ name, rows, actions, children, t, onClose }: {
  readonly name: string
  /** Rows of the shown bundle; absent for a detail that is not a whole bundle. */
  readonly rows?: readonly PackageRow[] | undefined
  readonly actions?: ReactNode
  readonly children: ReactNode
  readonly t: (key: PluginManagerLocaleKey) => string
  readonly onClose: () => void
}) {
  const heading = useId()
  const modules = new Map<string, Set<string> | undefined>()
  for (const row of rows ?? []) {
    if (row.serviceAccess === undefined) {
      if (!modules.has(row.moduleName)) modules.set(row.moduleName, undefined)
      continue
    }
    const services = modules.get(row.moduleName) ?? new Set<string>()
    for (const service of row.serviceAccess) services.add(service)
    modules.set(row.moduleName, services)
  }
  return <Sheet open className={css.detailSheet as string} title={name} closeLabel={t('detailClose')} onClose={onClose}
    footer={<>{actions}<Button variant="outline" size="sm" onClick={onClose}>{t('close')}</Button></>}>
    <div data-testid="plugin-detail-sheet">{children}</div>
    {rows === undefined ? null : <section className={css.sheetPermissions} aria-labelledby={heading}>
      <h4 id={heading}>{t('detailPermissions')}</h4>
      <p>{t('detailHostPermissions')}</p>
      {modules.size === 0 ? <p>{t('detailNoServiceAccess')}</p> : <dl>
        {[...modules].map(([moduleName, services]) => <div key={moduleName}>
          <dt><code>{moduleName}</code></dt>
          <dd>{services === undefined ? t('detailNoServiceAccess') : services.size === 0 ? t('detailNoDeclaredServices') :
            <ul>{[...services].sort().map(service => <li key={service}><code>{service}</code></li>)}</ul>}</dd>
        </div>)}
      </dl>}
    </section>}
  </Sheet>
}
