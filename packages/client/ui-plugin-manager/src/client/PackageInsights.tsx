/** Detail-page sections for a bundle's declared permissions and tools, and the dialog that reviews an update's permissions. */
import type { ReactNode } from 'react'
import type { PluginToolInfo, PluginUpdateReview } from '@moonweaveai/orsus-api-remotes/client'
import type { OrsusPermissionsManifest } from '@moonweaveai/orsus-package-manifest'
import { ErrorBar, Button, IconWarningOutlineRegular, Modal, Tag, toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { PackageView, UpdateReviewState } from './manager-store.ts'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

const EFFECT_KEYS = {
  read: 'toolEffectRead', write: 'toolEffectWrite', varies: 'toolEffectVaries', unattested: 'toolEffectUnattested',
} as const satisfies Record<PluginToolInfo['effect'], string>

const EFFECT_TONES = { read: 'neutral', write: 'warning', varies: 'info', unattested: 'quiet' } as const satisfies
  Record<PluginToolInfo['effect'], string>

/**
 * The tools one bundle's plugins registered. A tool belongs to the bundle when the plugin that attested it is the
 * bundle's package or one of the modules its rows load.
 * @param pkg - the bundle.
 * @param tools - every tool the registry lists.
 * @returns the bundle's tools in registry order.
 */
export function toolsOfPackage(pkg: Pick<PackageView, 'name' | 'rows'>, tools: readonly PluginToolInfo[]): PluginToolInfo[] {
  const owners = new Set([pkg.name, ...pkg.rows.map(row => row.moduleName)])
  return tools.filter(tool => tool.plugin !== undefined && owners.has(tool.plugin))
}

/** The permissions a manifest declares, as definition rows. */
export function PermissionRows({ permissions, t }: { readonly permissions: OrsusPermissionsManifest; readonly t: Translate }): ReactNode {
  return (
    <dl className={css.facts}>
      <div><dt>{t('permEffect')}</dt><dd>{t(permissions.effect === 'write' ? 'permWrite' : 'permRead')}</dd></div>
      <div><dt>{t('permDomains')}</dt><dd>{permissions.domains.length === 0 ? t('permNone') : permissions.domains.join(', ')}</dd></div>
      <div><dt>{t('permDestinations')}</dt><dd>{permissions.dataDestinations.length === 0 ? t('permNone') : permissions.dataDestinations.join(', ')}</dd></div>
      <div><dt>{t('permSecrets')}</dt><dd>{t(permissions.secrets ? 'permYes' : 'permNo')}</dd></div>
    </dl>
  )
}

/**
 * The permissions and tools of an installed bundle.
 * @param props - the bundle, the registry's tools, and the dictionary.
 * @returns the sections, or nothing when the bundle declares no permissions and registers no tool.
 */
export function InsightSections({ pkg, tools, t }: {
  readonly pkg: PackageView
  readonly tools: readonly PluginToolInfo[]
  readonly t: Translate
}): ReactNode {
  const own = toolsOfPackage(pkg, tools)
  return (
    <>
      {pkg.permissions === undefined ? null : (
        <section className={css.detailSection} data-plugin-permissions>
          <h4 className={css.sectionTitle}>{t('permissionsSection')}</h4>
          <PermissionRows permissions={pkg.permissions} t={t} />
          <p className={css.detailDesc}>{t('permissionsDeclared')}</p>
        </section>
      )}
      {own.length === 0 ? null : (
        <section className={css.detailSection} data-plugin-tools>
          <h4 className={css.sectionTitle}>{t('toolsSection', { count: String(own.length) })}</h4>
          <ul className={css.rows} aria-label={t('toolsLabel')}>
            {own.map(tool => (
              <li key={tool.name} data-plugin-tool={tool.name}>
                <span>{toolDisplayName(tool.name)}</span>
                <code>{tool.name}</code>
                <Tag tone={EFFECT_TONES[tool.effect]}>{t(EFFECT_KEYS[tool.effect])}</Tag>
                <span className={css.detailDesc}>{tool.description}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** What a permission change means, as sentences; empty when nothing was added. */
function widenings(diff: Extract<PluginUpdateReview, { status: 'reviewed' }>['diff'], t: Translate): string[] {
  return [
    ...diff.effectRaised ? [t('diffEffectRaised')] : [],
    ...diff.secretsAdded ? [t('diffSecretsAdded')] : [],
    ...diff.domainsAdded.length === 0 ? [] : [t('diffDomainsAdded', { list: diff.domainsAdded.join(', ') })],
    ...diff.dataDestinationsAdded.length === 0 ? [] : [t('diffDestinationsAdded', { list: diff.dataDestinationsAdded.join(', ') })],
  ]
}

/**
 * The dialog an update opens before anything is removed: the permissions it adds, what could not be read, or why
 * the target was refused. An invalid signature refuses the update outright.
 * @param props - the review state, the package title, the dictionary, and the decisions.
 * @returns the dialog.
 */
export function UpdateReviewDialog({ review, name, t, onConfirm, onCancel }: {
  readonly review: UpdateReviewState
  readonly name: string
  readonly t: Translate
  readonly onConfirm: () => void
  readonly onCancel: () => void
}): ReactNode {
  const ready = review.phase === 'ready' ? review.review : undefined
  const blocked = ready?.status === 'refused' && ready.problem === 'invalid-signature'
  return (
    <Modal open onClose={onCancel} title={t('updateReviewTitle', { name })} closeLabel={t('close')}
      description={t(review.phase === 'ready' && ready?.status === 'reviewed' ? 'updateReviewDescription' : 'updateReviewReading')}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel}>{t('cancel')}</Button>
          {review.phase === 'ready' && !blocked
            ? <Button variant="primary" autoFocus onClick={onConfirm}>{t('updateAnyway')}</Button>
            : null}
        </>
      )}>
      <div className={css.detailSections} data-update-review={review.phase}>
        {review.phase === 'reading' ? <p className={css.detailDesc} role="status">{t('updateReviewReading')}</p> : null}
        {review.phase === 'failed' ? <ErrorBar>{t('updateReviewFailed')}</ErrorBar> : null}
        {ready?.status === 'refused' ? (
          <ErrorBar>
            <IconWarningOutlineRegular size={14} aria-hidden="true" />
            {blocked ? t('updateInvalidSignature') : t('updateReviewRefused', { reason: ready.reason })}
          </ErrorBar>
        ) : null}
        {ready?.status === 'reviewed' ? (
          <>
            {widenings(ready.diff, t).length === 0 ? null : (
              <ul className={css.rows} aria-label={t('diffAdds')}>
                {widenings(ready.diff, t).map(line => <li key={line}>{line}</li>)}
              </ul>
            )}
            {ready.problems.length === 0 ? null : <p className={css.reason} role="status">{t('updateReviewProblems', { list: ready.problems.join('; ') })}</p>}
            <section className={css.detailSection}>
              <h4 className={css.sectionTitle}>{t('permissionsTarget', { version: ready.target.version ?? '' })}</h4>
              {ready.target.permissions === undefined
                ? <p className={css.detailDesc}>{t('permissionsNone')}</p>
                : <PermissionRows permissions={ready.target.permissions} t={t} />}
            </section>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
