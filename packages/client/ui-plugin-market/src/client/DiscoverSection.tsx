/** Discover: search one plugin market index, read an entry's page, and install a version. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  IconSlidersTwoOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular, Input, Menu, Modal, Pill,
  PluginArtworkDefault, Sheet, StateDot, Switch, Tag, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { MarketCompatibility, MarketListingEntry, MarketListingVersion, MarketSearchResult, MarketSort } from '@moonweaveai/dsh-api-remotes/client'
import type { DiscoverFace, DiscoverState, ListingFailure, ListingState, SourceFailure } from './market-store.ts'
import {
  displayDeclarations, flipped, indexLabel, presentedVersion, RISK_TAGS, sourceFacts, withText, type DiscoverQuery, type SourceFact,
} from './presentation.ts'
import css from './DiscoverSection.module.css'

/** Props of the Discover tab. */
export type DiscoverSectionProps = PropsRuntime<'plugins.tab'> & PropsLocale<'pluginMarket'> & InjectFace<DiscoverFace>

type Translate = DiscoverSectionProps['t']

/** The injected actions, without the reactive sources the renderer binds as hooks. */
type DiscoverActions = Omit<DiscoverFace, 'hooks'>

/** Typing pause before the query text is sent. */
const TEXT_DELAY_MS = 250
/** Artwork size inside the 42px icon frame, as on the Installed tab. */
const ICON = 30

const FAILURE_KEYS = {
  fetch: 'readFailed',
  invalid: 'readInvalid',
  changed: 'readChanged',
} as const satisfies Record<ListingFailure, string>

const FACT_KEYS = {
  package: 'factPackage',
  registry: 'factRegistry',
  repository: 'factRepository',
  commit: 'factCommit',
  directory: 'factDirectory',
} as const satisfies Record<SourceFact['kind'], string>

const TRUST_TONES = { verified: 'success', unsigned: 'neutral', 'unknown-publisher': 'warning', invalid: 'danger' } as const satisfies
  Record<MarketListingVersion['trust'], string>

const TRUST_KEYS = {
  verified: 'trustVerified', unsigned: 'trustUnsigned', 'unknown-publisher': 'trustUnknown', invalid: 'trustInvalid',
} as const satisfies Record<MarketListingVersion['trust'], string>

const TRUST_NOTE_KEYS = {
  verified: 'trustVerifiedNote', unsigned: 'trustUnsignedNote', 'unknown-publisher': 'trustUnknownNote', invalid: 'trustInvalidNote',
} as const satisfies Record<MarketListingVersion['trust'], string>

const RISK_KEYS = {
  writes: 'riskWrites', network: 'riskNetwork', secrets: 'riskSecrets', 'external-data': 'riskExternalData',
} as const satisfies Record<MarketListingVersion['riskTags'][number], string>

const HIDE_KEYS = {
  writes: 'hideWrites', network: 'hideNetwork', secrets: 'hideSecrets', 'external-data': 'hideExternalData',
} as const satisfies Record<MarketListingVersion['riskTags'][number], string>

/** The trust result of a version as a badge; an unsigned version shows none in a list, where silence is the common case. */
function TrustBadge({ version, t, always = false }: {
  readonly version: MarketListingVersion
  readonly t: Translate
  readonly always?: boolean
}): ReactNode {
  if (version.trust === 'unsigned' && !always) return null
  return <span data-market-trust={version.trust}><Tag tone={TRUST_TONES[version.trust]}>{t(TRUST_KEYS[version.trust])}</Tag></span>
}

/** The risk tags of a verified version. */
function RiskTags({ version, t }: { readonly version: MarketListingVersion; readonly t: Translate }): ReactNode {
  return <>{version.riskTags.map(tag => <span key={tag} data-market-risk={tag}><Tag tone="warning">{t(RISK_KEYS[tag])}</Tag></span>)}</>
}

/** Whether installation is refused outright: the declared permissions carry a signature that does not verify. */
function refusedBySignature(version: MarketListingVersion): boolean {
  return version.trust === 'invalid'
}

function MarketIcon({ src, size }: { readonly src: string | undefined; readonly size: number }): ReactNode {
  const [failed, setFailed] = useState<string>()
  return src === undefined || src === failed
    ? <PluginArtworkDefault size={size} />
    : (
      <img className={css.image} src={src} width={size} height={size} alt="" loading="lazy" referrerPolicy="no-referrer"
        onError={() => { setFailed(src) }} />
    )
}

function sourceFailureText(failure: SourceFailure, t: Translate): string {
  switch (failure.kind) {
    case 'invalid': return t('sourceInvalid')
    case 'duplicate': return t('sourceDuplicate')
    case 'unavailable': return t('sourceUnavailable')
    case 'other': return t('sourceFailed')
  }
}

function entryTitle(entry: MarketListingEntry, face: DiscoverActions): string {
  return entry.title === undefined ? entry.name : face.resolveText(entry.title)
}

/** A version chosen for installation, with the entry it belongs to. */
interface InstallChoice {
  readonly entry: MarketListingEntry
  readonly version: MarketListingVersion
}

/** Whether installation accepts a version: compatible, or covered by an exemption. */
function installable(compatibility: MarketCompatibility): boolean {
  return compatibility.compatible || compatibility.exempted
}

/** The permissions one version declares, with what to make of them. */
function PermissionFacts({ version, t }: { readonly version: MarketListingVersion; readonly t: Translate }): ReactNode {
  const { permissions } = version
  return (
    <>
      <p className={css.detailDescription} data-market-trust-note={version.trust}>{t(TRUST_NOTE_KEYS[version.trust])}</p>
      {permissions === undefined ? null : (
        <dl className={css.facts}>
          <div><dt>{t('permEffect')}</dt><dd>{t(permissions.effect === 'write' ? 'permWrite' : 'permRead')}</dd></div>
          <div><dt>{t('permDomains')}</dt><dd>{permissions.domains.length === 0 ? t('permNone') : permissions.domains.join(', ')}</dd></div>
          <div><dt>{t('permDestinations')}</dt><dd>{permissions.dataDestinations.length === 0 ? t('permNone') : permissions.dataDestinations.join(', ')}</dd></div>
          <div><dt>{t('permSecrets')}</dt><dd>{t(permissions.secrets ? 'permYes' : 'permNo')}</dd></div>
        </dl>
      )}
    </>
  )
}

function formatDate(timestamp: number, language: string, style: 'medium' | 'long'): string {
  return new Intl.DateTimeFormat(language, { dateStyle: style }).format(new Date(timestamp * 1000))
}

/** The one action an entry offers in its current state; Install chooses its default version. */
function EntryAction({ entry, title, t, onInstall, onOpenInstalled, prominent = false }: {
  readonly entry: MarketListingEntry
  readonly title: string
  readonly t: Translate
  readonly onInstall: (version: MarketListingVersion) => void
  readonly onOpenInstalled: () => void
  readonly prominent?: boolean
}): ReactNode {
  const { status } = entry.installation
  if (status !== 'not-installed') {
    return (
      <Button variant="ghost" size="sm" aria-label={t('openInstalled', { name: title })} onClick={onOpenInstalled}>
        {t(status === 'update-available' ? 'statusUpdate' : status === 'provided' ? 'statusProvided' : 'statusInstalled')}
      </Button>
    )
  }
  const version = presentedVersion(entry)
  if (refusedBySignature(version)) {
    return (
      <Tooltip label={t('trustInvalidNote')} side="bottom" portal delayMs={300}>
        <Button variant="outline" size="sm" className={css.blocked} aria-disabled="true" aria-label={t('installTitle', { name: title })}>
          {t('install')}
        </Button>
      </Tooltip>
    )
  }
  if (!version.compatibility.compatible && !version.compatibility.exempted) {
    return (
      <Tooltip label={t('noCompatibleVersion', { runtime: version.compatibility.runtimeVersion })} side="bottom" portal delayMs={300}>
        <Button variant="outline" size="sm" className={css.blocked} aria-disabled="true" aria-label={t('installTitle', { name: title })}>
          {t('install')}
        </Button>
      </Tooltip>
    )
  }
  return <Button variant={prominent ? 'primary' : 'outline'} size={prominent ? 'md' : 'sm'} aria-label={t('installTitle', { name: title })} onClick={() => { onInstall(version) }}>{t('install')}</Button>
}

/** One market plugin as a compact row: the whole row opens its detail, and the end holds its one control. */
function EntryCard({ entry, t, face, category, onOpen, onInstall, onOpenInstalled, control }: {
  readonly entry: MarketListingEntry
  readonly t: Translate
  readonly face: DiscoverActions
  readonly category: string | undefined
  readonly onOpen: () => void
  readonly onInstall: (version: MarketListingVersion) => void
  readonly onOpenInstalled: () => void
  readonly control: ReturnType<NonNullable<DiscoverSectionProps['installedBundle']>>
}): ReactNode {
  const title = entryTitle(entry, face)
  const version = presentedVersion(entry)
  return (
    <li className={css.card} data-market-entry={entry.name}>
      <span className={css.icon} aria-hidden="true"><MarketIcon src={entry.icon} size={ICON} /></span>
      <div className={css.main}>
        <div className={css.titleRow}>
          <button type="button" className={css.cardOpen} aria-label={t('openEntry', { name: title })} onClick={onOpen}>{title}</button>
          <Tag tone="neutral">{version.version}</Tag>
          {category === undefined ? null : <Tag tone="neutral">{category}</Tag>}
          <TrustBadge version={version} t={t} />
          <RiskTags version={version} t={t} />
        </div>
        {entry.description === undefined ? null : <span className={css.description}>{face.resolveText(entry.description)}</span>}
      </div>
      <div className={css.cardEnd}>
        {control === undefined ? <EntryAction entry={entry} title={title} t={t} onInstall={onInstall} onOpenInstalled={onOpenInstalled} />
          : <Switch checked={control.enabled} disabled={control.disabled} title={control.title} onChange={control.setEnabled} label={t('enable', { name: title })} />}
      </div>
    </li>
  )
}

/** One row of the version list: its state tags and an Install button when installation accepts it. */
function VersionRow({ entry, version, title, t, language, onInstall }: {
  readonly entry: MarketListingEntry
  readonly version: MarketListingVersion
  readonly title: string
  readonly t: Translate
  readonly language: string
  readonly onInstall: (version: MarketListingVersion) => void
}): ReactNode {
  const current = entry.installation.installedVersion === version.version
  // DSH ships a provided bundle; the market cannot replace it.
  const offered = !current && entry.installation.status !== 'provided' && installable(version.compatibility) && !refusedBySignature(version)
  const { compatibility } = version
  return (
    <li className={css.versionRow} data-market-version={version.version}>
      <div className={css.main}>
        <div className={css.titleRow}>
          <span className={css.strong}>{version.version}</span>
          {version.version === entry.defaultVersion ? <Tag tone="info">{t('versionDefault')}</Tag> : null}
          {version.version.split('+')[0]?.includes('-') === true ? <Tag tone="neutral">{t('versionPrerelease')}</Tag> : null}
          {current ? <Tag tone="success">{t('versionInstalled')}</Tag> : null}
          <TrustBadge version={version} t={t} />
          {compatibility.compatible ? null : <Tag tone="warning">{t(compatibility.exempted ? 'versionExempted' : 'versionIncompatible')}</Tag>}
        </div>
        <span className={css.meta}>
          {compatibility.compatible
            ? formatDate(version.publishTimestamp, language, 'medium')
            : compatibility.exempted
              ? t('exempted')
              : t('incompatible', { runtime: compatibility.runtimeVersion, range: Object.values(compatibility.requirements).join(' ') })}
        </span>
      </div>
      {!offered ? null : (
        <Button variant="ghost" size="sm" aria-label={t('installVersionTitle', { name: title, version: version.version })}
          onClick={() => { onInstall(version) }}>
          {t('install')}
        </Button>
      )}
    </li>
  )
}

function EntryDetail({ entry, listing, t, face, language, onBack, onInstall, onOpenInstalled }: {
  readonly entry: MarketListingEntry
  readonly listing: MarketSearchResult
  readonly t: Translate
  readonly face: DiscoverActions
  readonly language: string
  readonly onBack: () => void
  readonly onInstall: (version: MarketListingVersion) => void
  readonly onOpenInstalled: () => void
}): ReactNode {
  const title = entryTitle(entry, face)
  const version = presentedVersion(entry)
  const date = formatDate(version.publishTimestamp, language, 'long')
  const categoryId = entry.metadata.category
  const category = categoryId === undefined ? undefined : listing.metadata.categories[categoryId]
  const labels = displayDeclarations(listing.metadata.labels, face.resolveText, language)
    .filter(label => entry.metadata.labels.includes(label.id))
  const { compatibility } = version
  return (
    <Sheet open title={title} closeLabel={t('close')} onClose={onBack}
      footer={<Button variant="outline" size="sm" onClick={onBack}>{t('close')}</Button>}>
      <div className={css.detail} data-market-detail={entry.name}>
        <div className={css.detailHead}>
          <span className={css.icon} aria-hidden="true"><MarketIcon src={entry.icon} size={ICON} /></span>
          <div className={css.main}>
            <div className={css.titleRow}>
              <h3 className={css.detailTitle}>{title}</h3>
              <Tag tone="neutral">{version.version}</Tag>
            </div>
            {title === entry.name ? null : <span className={css.meta}>{entry.name}</span>}
          </div>
          <EntryAction entry={entry} title={title} t={t} prominent onInstall={onInstall} onOpenInstalled={onOpenInstalled} />
        </div>
        {entry.description === undefined ? null : <section className={css.detailSection}>
          <h4 className={css.sectionTitle}>{t('detailAbout')}</h4>
          <p className={css.detailDescription}>{face.resolveText(entry.description)}</p>
        </section>}
        {compatibility.compatible ? null : (
          <p className={css.notice} role="note">
            <IconWarningOutlineRegular size={14} aria-hidden="true" />
            <span>
              {compatibility.exempted
                ? t('exempted')
                : t('incompatible', { runtime: compatibility.runtimeVersion, range: Object.values(compatibility.requirements).join(' ') })}
            </span>
          </p>
        )}
        <section className={css.detailSection}>
          <h4 className={css.sectionTitle}>{t('detailPermissions')}</h4>
          <div className={css.tags}><TrustBadge version={version} t={t} always /><RiskTags version={version} t={t} /></div>
          <PermissionFacts version={version} t={t} />
          <p className={css.detailDescription}>{t('detailPermissionScope')}</p>
        </section>
        <section className={css.detailSection}>
          <h4 className={css.sectionTitle}>{t('factSource')}</h4>
          <dl className={css.facts}>
            {entry.author === undefined ? null : <div><dt>{t('factAuthor')}</dt><dd>{entry.author}</dd></div>}
            {entry.homepage === undefined ? null : (
              <div>
                <dt>{t('factHomepage')}</dt>
                <dd><a className={css.link} href={entry.homepage} target="_blank" rel="noopener noreferrer">{entry.homepage}</a></dd>
              </div>
            )}
            {entry.repository === undefined ? null : (
              <div>
                <dt>{t('factSourceCode')}</dt>
                <dd>
                  <a className={css.link} href={entry.repository.url} target="_blank" rel="noopener noreferrer">{entry.repository.url}</a>
                  {entry.repository.directory === undefined ? null : <> <code>{entry.repository.directory}</code></>}
                </dd>
              </div>
            )}
            {sourceFacts(entry.name, version).map(fact => (
              <div key={fact.kind}><dt>{t(FACT_KEYS[fact.kind])}</dt><dd><code>{fact.value}</code></dd></div>
            ))}
            <div><dt>{t('factPublished')}</dt><dd>{date}</dd></div>
            {category === undefined ? null : <div><dt>{t('factCategory')}</dt><dd>{face.resolveText(category.title)}</dd></div>}
            {labels.length === 0 ? null : (
              <div><dt>{t('factLabels')}</dt><dd className={css.tags}>{labels.map(label => <Tag key={label.id}>{label.title}</Tag>)}</dd></div>
            )}
            <div><dt>{t('factMarket')}</dt><dd>{face.resolveText(listing.title)}</dd></div>
          </dl>
        </section>
        <section className={css.detailSection}>
          <h4 className={css.sectionTitle}>{t('versionsTitle')}</h4>
          <ul className={css.versions} aria-label={t('versionsLabel', { name: title })}>
            {entry.versions.map(item => (
              <VersionRow key={item.version} entry={entry} version={item} title={title} t={t} language={language} onInstall={onInstall} />
            ))}
          </ul>
        </section>
      </div>
    </Sheet>
  )
}

function SourcesDialog({ state, t, face }: {
  readonly state: DiscoverState
  readonly t: Translate
  readonly face: DiscoverActions
}): ReactNode {
  return (
    <Modal open={state.editing} onClose={face.toggleSources} title={t('sourcesTitle')} closeLabel={t('close')}
      description={t('sourcesDescription')} className={css.dialog as string}>
      <div className={css.dialogBody}>
        {state.indexes.length === 0 ? null : (
          <ul className={css.sourceList} aria-label={t('sourcesLabel')}>
            {state.indexes.map(index => (
              <li key={index.url} className={css.sourceRow}>
                <div className={css.main}>
                  <span className={css.strong}>{indexLabel(index, face.resolveText)}</span>
                  <span className={css.meta}>{index.url}</span>
                  {index.error === undefined ? null : <span className={css.sourceError}>{index.error}</span>}
                </div>
                <Tooltip label={t('removeSource')} side="bottom" portal delayMs={300}>
                  <Button variant="ghost" size="sm" icon={<IconTrashOutlineRegular size={13} />}
                    aria-label={t('removeSourceNamed', { url: index.url })} disabled={state.saving}
                    onClick={() => { face.removeSource(index.url) }} />
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
        <form className={css.sourceForm} onSubmit={(event) => { event.preventDefault(); face.addSource() }}>
          <Input className={css.grow as string} value={state.draft} placeholder={t('sourcePlaceholder')} aria-label={t('sourceUrl')}
            aria-invalid={state.sourceFailure !== null} data-modal-autofocus onChange={(event) => { face.editDraft(event.target.value) }} />
          <Button type="submit" variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13} />}
            disabled={state.saving || state.draft.trim() === ''}>
            {t('addSource')}
          </Button>
        </form>
        {state.sourceFailure === null ? null : <p className={css.error} role="alert">{sourceFailureText(state.sourceFailure, t)}</p>}
        <p className={css.notice} role="note">
          <IconWarningOutlineRegular size={14} aria-hidden="true" />
          <span>{t('sourcesTrust')}</span>
        </p>
      </div>
    </Modal>
  )
}

function ConfirmDialog({ choice, t, face, onCancel, onConfirm }: {
  readonly choice: InstallChoice | null
  readonly t: Translate
  readonly face: DiscoverActions
  readonly onCancel: () => void
  readonly onConfirm: (choice: InstallChoice) => void
}): ReactNode {
  if (choice === null) return null
  const { entry, version } = choice
  const title = entryTitle(entry, face)
  return (
    <Modal open onClose={onCancel} title={t('confirmTitle', { name: title })} closeLabel={t('close')} className={css.dialog as string}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" autoFocus disabled={refusedBySignature(version)} onClick={() => { onConfirm(choice) }}>{t('install')}</Button>
        </>
      )}>
      <div className={css.dialogBody}>
        <div className={css.confirmHead}>
          <span className={css.icon} aria-hidden="true"><MarketIcon src={entry.icon} size={ICON} /></span>
          <div className={css.main}>
            <span className={css.strong}>{title}</span>
            <span className={css.meta}>{version.version}</span>
          </div>
        </div>
        <dl className={css.facts}>
          {entry.author === undefined ? null : <div><dt>{t('factAuthor')}</dt><dd>{entry.author}</dd></div>}
          {sourceFacts(entry.name, version).map(fact => (
            <div key={fact.kind}><dt>{t(FACT_KEYS[fact.kind])}</dt><dd><code>{fact.value}</code></dd></div>
          ))}
        </dl>
        <div className={css.tags}><TrustBadge version={version} t={t} always /><RiskTags version={version} t={t} /></div>
        <PermissionFacts version={version} t={t} />
        {version.compatibility.compatible ? null : (
          <p className={css.notice} role="note"><IconWarningOutlineRegular size={14} aria-hidden="true" /><span>{t('exempted')}</span></p>
        )}
        <p className={css.notice} role="note"><IconWarningOutlineRegular size={14} aria-hidden="true" /><span>{t('installTrust')}</span></p>
      </div>
    </Modal>
  )
}

function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <ul className={css.cards} role="status" aria-label={label} aria-busy="true">
      {[0, 1, 2, 3, 4, 5].map(index => <li key={index} className={css.skeletonCard} aria-hidden="true" />)}
    </ul>
  )
}

/** The toolbar menu that is open; at most one is. */
type OpenMenu = 'market' | 'sort' | 'filter' | 'safety' | null

/** The sort menu id of a sort. */
function sortMenuId(sort: MarketSort): string {
  return sort.kind === 'key' ? `key:${sort.id}` : sort.kind
}

/** Whether a query selects every plugin of the index. */
function unfiltered(query: DiscoverQuery): boolean {
  return query.text.trim() === '' && query.category === null && query.labels.length === 0
    && (query.trust ?? []).length === 0 && (query.hideRisks ?? []).length === 0
}

function Browser({ state, listing, t, face, language, onInstall, openPackage, installedBundle, choosing }: {
  readonly state: DiscoverState
  readonly listing: ListingState
  readonly t: Translate
  readonly face: DiscoverActions
  readonly language: string
  readonly onInstall: (choice: InstallChoice) => void
  readonly openPackage: (name: string) => void
  readonly installedBundle: DiscoverSectionProps['installedBundle']
  readonly choosing: boolean
}): ReactNode {
  const { query, value } = listing
  const [text, setText] = useState(query.text)
  const [menu, setMenu] = useState<OpenMenu>(null)
  const [opened, setOpened] = useState<MarketListingEntry | null>(null)
  useEffect(() => {
    if (text === query.text) return undefined
    const timer = setTimeout(() => { face.search(withText(query, text)) }, TEXT_DELAY_MS)
    return () => { clearTimeout(timer) }
  }, [text, query, face])
  const declarations = useMemo(() => ({
    categories: value === null ? [] : displayDeclarations(value.metadata.categories, face.resolveText, language),
    labels: value === null ? [] : displayDeclarations(value.metadata.labels, face.resolveText, language),
    sortKeys: value === null ? [] : displayDeclarations(value.metadata.sortKeys, face.resolveText, language),
  }), [value, face, language])
  // A reload keeps the opened plugin current while its page is loaded.
  const openEntry = opened === null ? undefined : value?.entries.find(entry => entry.name === opened.name) ?? opened
  const detail = openEntry !== undefined && value !== null && !choosing
    ? (
      <EntryDetail entry={openEntry} listing={value} t={t} face={face} language={language} onBack={() => { setOpened(null) }}
        onInstall={(version) => { onInstall({ entry: openEntry, version }) }} onOpenInstalled={() => { openPackage(openEntry.name) }} />
    )
    : null
  const selected = state.indexes.find(index => index.url === listing.url) ?? { url: listing.url }
  const market = indexLabel(selected, face.resolveText)
  const { sort } = query
  const sortOptions = [
    ...query.text.trim() === '' ? [] : [{ id: 'relevance', label: t('sortRelevance') }],
    { id: 'index', label: t('sortDefault') },
    { id: 'published', label: t('sortPublished') },
    ...declarations.sortKeys.map(item => ({ id: `key:${item.id}`, label: item.title })),
  ]
  // The Controller drops a sort key the index no longer declares, and relevance follows the text.
  const sortName = (sortOptions.find(option => option.id === sortMenuId(sort)) as { label: string }).label
  const directed = sort.kind === 'published' || sort.kind === 'key'
  const chooseSort = (id: string): void => {
    setMenu(null)
    if (id === 'direction' && directed) {
      face.search({ ...query, sort: { ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' } })
      return
    }
    if (id === 'index' || id === 'relevance') {
      face.search({ ...query, sort: { kind: id } })
      return
    }
    if (id === 'published') {
      face.search({ ...query, sort: { kind: 'published', direction: 'desc' } })
      return
    }
    const key = declarations.sortKeys.find(item => `key:${item.id}` === id)
    /* v8 ignore next -- every other menu id names a declared sort key */
    if (key !== undefined) face.search({ ...query, sort: { kind: 'key', id: key.id, direction: key.declaration.order } })
  }
  const toggleMenu = (name: Exclude<OpenMenu, null>): void => { setMenu(menu === name ? null : name) }
  const busy = listing.status === 'loading' && value !== null
  const trustChoices = query.trust ?? []
  const riskChoices = query.hideRisks ?? []
  return (
    <>
      <div className={css.browserContent} aria-hidden={openEntry !== undefined || choosing || undefined}>
        <div className={css.toolbar}>
          <Menu open={menu === 'market'} onClose={() => { setMenu(null) }} portal autoFocus selectedId={listing.url}
            items={state.indexes.map(index => ({ id: index.url, label: indexLabel(index, face.resolveText) }))}
            footer={[{ id: 'manage', label: t('manageSources'), icon: <IconSlidersTwoOutlineRegular size={14} /> }]}
            onSelect={(id) => {
              setMenu(null)
              if (id === 'manage') face.toggleSources()
              else face.select(id)
            }}
            anchor={(
              <Button variant="ghost" size="sm" className={css.marketButton} aria-haspopup="menu" aria-expanded={menu === 'market'}
                aria-label={t('marketMenu', { market })} onClick={() => { toggleMenu('market') }}>
                <span className={css.marketName}>{market}</span>
                <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </Button>
            )} />
          <Input className={css.search as string} type="search" icon={<IconSearchOutlineRegular size={14} />} value={text}
            placeholder={t('search')} aria-label={t('search')} onChange={(event) => { setText(event.target.value) }} />
          {declarations.labels.length === 0 ? null : (
            <Menu open={menu === 'filter'} onClose={() => { setMenu(null) }} portal autoFocus align="end" selectedIds={query.labels}
              items={declarations.labels.map(item => ({ id: item.id, label: item.title }))}
              onSelect={(id) => {
                const labels = query.labels.includes(id) ? query.labels.filter(label => label !== id) : [...query.labels, id]
                face.search({ ...query, labels })
              }}
              anchor={(
                <Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={menu === 'filter'}
                  icon={<IconSlidersTwoOutlineRegular size={13} />} onClick={() => { toggleMenu('filter') }}>
                  {query.labels.length === 0 ? t('filter') : t('filterCount', { count: String(query.labels.length) })}
                </Button>
              )} />
          )}
          <Menu open={menu === 'safety'} onClose={() => { setMenu(null) }} portal autoFocus align="end"
            selectedIds={[...trustChoices.map(id => `trust:${id}`), ...riskChoices.map(id => `hide:${id}`)]}
            items={[
              { id: 'trust:verified', label: t('onlyVerified') },
              ...RISK_TAGS.map(tag => ({ id: `hide:${tag}`, label: t(HIDE_KEYS[tag]) })),
            ]}
            onSelect={(id) => {
              if (id === 'trust:verified') face.search({ ...query, trust: flipped(query.trust, 'verified') })
              else face.search({ ...query, hideRisks: flipped(query.hideRisks, id.slice('hide:'.length) as (typeof RISK_TAGS)[number]) })
            }}
            anchor={(
              <Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={menu === 'safety'}
                icon={<IconWarningOutlineRegular size={13} />} onClick={() => { toggleMenu('safety') }}>
                {trustChoices.length + riskChoices.length === 0
                  ? t('safety') : t('safetyCount', { count: String(trustChoices.length + riskChoices.length) })}
              </Button>
            )} />
          <Menu open={menu === 'sort'} onClose={() => { setMenu(null) }} portal autoFocus align="end" selectedId={sortMenuId(sort)}
            items={sortOptions}
            {...directed
              ? { footer: [{ id: 'direction', label: t(sort.direction === 'asc' ? 'switchToDescending' : 'switchToAscending') }] }
              : {}}
            onSelect={chooseSort}
            anchor={(
              <Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={menu === 'sort'} onClick={() => { toggleMenu('sort') }}>
                {t('sortBy', { sort: sortName })}
                <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </Button>
            )} />
          <Tooltip label={t('refresh')} side="bottom" portal delayMs={500} focusDelayMs={500}>
            <Button variant="ghost" size="sm" aria-label={t('refresh')} disabled={listing.status === 'loading'} onClick={face.refresh}
              icon={busy ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular size={14} />} />
          </Tooltip>
        </div>
        {declarations.categories.length === 0 ? null : (
          <div className={css.categories} role="group" aria-label={t('categoriesLabel')}>
            <Pill active={query.category === null} aria-pressed={query.category === null}
              onClick={() => { face.search({ ...query, category: null }) }}>
              {t('allCategories')}
            </Pill>
            {declarations.categories.map(item => (
              <Pill key={item.id} active={query.category === item.id} aria-pressed={query.category === item.id}
                onClick={() => { face.search({ ...query, category: item.id }) }}>
                {item.title}
              </Pill>
            ))}
          </div>
        )}
        {listing.failure === null ? null : (
          <div className={css.failure}>
            <p className={css.error} role="alert">
              <StateDot state="error" />{t(FAILURE_KEYS[listing.failure])}
            </p>
            <Button variant="outline" size="sm" onClick={face.retry}>{t('retry')}</Button>
          </div>
        )}
        {value === null
          ? listing.status === 'loading' ? <ListSkeleton label={t('loading')} /> : null
          : value.total === 0
          // Results are published together with the query they answer.
            ? <p className={css.muted}>{t(unfiltered(listing.answered as DiscoverQuery) ? 'emptyIndex' : 'noMatches')}</p>
            : (
              <>
                <ul className={css.cards} aria-busy={busy}>
                  {value.entries.map(entry => (
                    <EntryCard key={entry.name} entry={entry} t={t} face={face}
                      category={declarations.categories.find(item => item.id === entry.metadata.category)?.title}
                      onOpen={() => { setOpened(entry) }} onInstall={(version) => { onInstall({ entry, version }) }}
                      control={entry.installation.status === 'not-installed' ? undefined : installedBundle?.(entry.name)}
                      onOpenInstalled={() => { openPackage(entry.name) }} />
                  ))}
                </ul>
                {value.nextOffset === null
                  ? null
                  : (
                    <Button variant="outline" size="sm" className={css.more} disabled={listing.status !== 'ready'} onClick={face.more}>
                      {t('showMore')}
                    </Button>
                  )}
              </>
            )}
      </div>
      {detail}
    </>
  )
}

/** Render the Discover tab of the Plugins page. */
export function DiscoverSection(props: DiscoverSectionProps): ReactNode {
  const { t, install, openPackage } = props
  const face: DiscoverActions = props
  const state = props.useDiscover(snapshot => snapshot)
  const language = props.useLocale(snapshot => snapshot.active)
  const [confirming, setConfirming] = useState<InstallChoice | null>(null)
  useEffect(() => { props.ensure() }, [props.ensure])
  let body: ReactNode
  if (state.status === 'idle' || state.status === 'loading') {
    body = <ListSkeleton label={t('loading')} />
  } else if (state.status === 'error') {
    body = (
      <div className={css.failure}>
        <p className={css.error} role="alert"><StateDot state="error" />{t('sourcesFailed')}</p>
        <Button variant="outline" size="sm" onClick={props.reload}>{t('retry')}</Button>
      </div>
    )
  } else if (state.listing === null) {
    body = (
      <div className={css.empty}>
        <PluginArtworkDefault size={48} />
        <p className={css.emptyTitle}>{t('emptyTitle')}</p>
        <p className={css.muted}>{t('emptyDescription')}</p>
        <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13} />} onClick={props.toggleSources}>
          {t('addFirstSource')}
        </Button>
      </div>
    )
  } else {
    body = (
      <Browser key={state.listing.url} state={state} listing={state.listing} t={t} face={face} language={language}
        onInstall={(choice) => { setConfirming(choice) }} openPackage={openPackage}
        installedBundle={props.installedBundle} choosing={confirming !== null} />
    )
  }
  return (
    <div className={css.section} data-plugin-tab="discover">
      {body}
      <SourcesDialog state={state} t={t} face={face} />
      <ConfirmDialog choice={confirming} t={t} face={face} onCancel={() => { setConfirming(null) }}
        onConfirm={({ entry, version }) => {
          setConfirming(null)
          install({ ...version.install, title: entryTitle(entry, face), version: version.version })
        }} />
    </div>
  )
}
