/** Device-level bundle details displayed using the shared side sheet. */
import { useId, type ReactNode } from 'react'
import { Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { PluginManagerLocaleKey } from './locales.ts'
import type { PackageRow } from './manager-store.ts'
import css from './PluginManagerPage.module.css'

/**
 * Present a bundle’s configuration and its declared Host service dependencies.
 * @param props - display name, plugin rows, detail contents, translator and dismissal.
 * @returns the mounted detail sheet.
 */
export function PluginDetailSheet({ name, rows, children, t, onClose }: {
  readonly name: string
  readonly rows: readonly PackageRow[]
  readonly children: ReactNode
  readonly t: (key: PluginManagerLocaleKey) => string
  readonly onClose: () => void
}) {
  const heading = useId()
  const modules = new Map<string, Set<string> | undefined>()
  for (const row of rows) {
    if (row.serviceAccess === undefined) {
      if (!modules.has(row.moduleName)) modules.set(row.moduleName, undefined)
      continue
    }
    const services = modules.get(row.moduleName) ?? new Set<string>()
    for (const service of row.serviceAccess) services.add(service)
    modules.set(row.moduleName, services)
  }
  return <Sheet open className={css.detailSheet ?? ''} title={name} closeLabel={t('detailClose')} onClose={onClose}>
    <div data-testid="plugin-detail-sheet">{children}</div>
    <section className={css.sheetPermissions} aria-labelledby={heading}>
      <h4 id={heading}>{t('detailPermissions')}</h4>
      <p>{t('detailHostPermissions')}</p>
      {modules.size === 0 ? <p>{t('detailNoServiceAccess')}</p> : <dl>
        {[...modules].map(([moduleName, services]) => <div key={moduleName}>
          <dt><code>{moduleName}</code></dt>
          <dd>{services === undefined ? t('detailNoServiceAccess') : services.size === 0 ? t('detailNoDeclaredServices') :
            <ul>{[...services].sort().map(service => <li key={service}><code>{service}</code></li>)}</ul>}</dd>
        </div>)}
      </dl>}
    </section>
  </Sheet>
}
