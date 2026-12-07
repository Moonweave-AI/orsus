/** Per-page fields and inherited database fields share their value editors and explicit schema owner. */
import { useState } from 'react'
import { Button, Input, Menu, MenuItemButton, IconPlusOutlineRegular, IconEllipsisOutlineRegular, IconChevronDownOutlineRegular, IconCheckOutlineRegular, IconEditOutlineRegular, IconTrashOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceSnapshot, PageRecord } from '@moonweaveai/cantilune-api-space-controller/types'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpacePageProperties, PropertyIcon } from './SpaceDatabaseView.tsx'
import css from './SpacePageAttributes.module.css'

type Definition = SpaceSnapshot['databases'][number]['properties'][number]
type Scope = 'page' | 'database'
type Edit = { pageId: string; scope: Scope; property: Definition | null; expectedRevision: number }
const TYPES: readonly Definition['type'][] = [
  'text', 'number', 'select', 'multi-select', 'status', 'date', 'person', 'file', 'checkbox', 'url', 'email',
  'phone', 'member', 'formula', 'relation', 'rollup', 'created-time', 'created-by', 'last-edited', 'unique-id', 'button',
]

/**
 * Render editable page properties, or the column definitions of a database.
 * @param props - schema owners, visible values, and authorized page actions.
 * @returns compact field rows and contextual schema controls.
 */
export function SpacePageAttributes({ page, snapshot, actions, cellDrafts, t, onOpen, schemaOnly = false, rowEditor = false }: {
  readonly page: PageRecord & { id: string }
  readonly snapshot: SpaceSnapshot
  readonly cellDrafts?: import('./store.ts').SpaceScreen['cellDrafts'] | undefined
  readonly avatars: Readonly<Record<string, string>>
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly onOpen: (pageId: string) => void
  readonly schemaOnly?: boolean
  readonly rowEditor?: boolean
}) {
  const [editing, setEditing] = useState<Edit | null>(null)
  const [menuProperty, setMenuProperty] = useState<{ id: string; revision: number } | null>(null)
  const own = schemaOnly
    ? snapshot.databases.find(item => item.pageId === page.id)?.properties ?? []
    : snapshot.pageMeta.find(item => item.pageId === page.id)?.properties ?? []
  const inherited = schemaOnly ? undefined : snapshot.databases.find(item => item.pageId === page.parentId)
  const members = snapshot.members.filter(item => item.status === 'active').map(item => ({
    id: item.principalId,
    name: snapshot.principals.find(principal => principal.id === item.principalId)?.displayName ?? item.principalId,
  }))
  const ownScope = schemaOnly ? 'database' : 'page'
  const ownRevision = schemaOnly ? snapshot.databases.find(item => item.pageId === page.id)?.revision
    : snapshot.pageMeta.find(item => item.pageId === page.id)?.propertyRevision
  if (ownRevision === undefined) return <p role="alert">{t('property.unavailable')}</p>
  const edit = (pageId: string, scope: Scope, properties: readonly Definition[], propertyId: string, expectedRevision: number): void => {
    const property = properties.find(item => item.id === propertyId)
    if (property !== undefined) setEditing({ pageId, scope, property, expectedRevision })
  }
  const fields = (ownerId: string, scope: Scope, properties: readonly Definition[], revision: number) => <SpacePageProperties
    pageId={page.id}
    cellDrafts={cellDrafts}
    pages={snapshot.pages}
    properties={properties}
    schemaRevision={revision}
    rowEditor={rowEditor}
    values={snapshot.propertyValues}
    members={members}
    t={t}
    onDiscardCell={actions.discardCellDraft}
    onCellDraft={actions.updateCellDraft}
    onCell={(id, propertyId, text, expectedText) => actions.setCell(id, propertyId, text, expectedText)}
    buttonAgents={snapshot.agents}
    triggers={snapshot.triggers}
    onConfigureButton={actions.configurePropertyButton}
    onButton={(id, propertyId) => { void actions.executePropertyButton(id, propertyId) }}
    onOpen={onOpen}
    onEditProperty={(id, revision) => { edit(ownerId, scope, properties, id, revision) }}
    onRemoveProperty={(propertyId, expectedRevision) => {
      void actions.removePageProperty({ pageId: ownerId, scope, propertyId, expectedRevision })
    }}
  />
  const definitionForm = (definition: Edit) => <DefinitionForm key={`${definition.pageId}:${definition.property?.id ?? ''}`}
    editing={definition} inline={schemaOnly} t={t} onSubmit={async (name, type, expectedRevision) => {
      const accepted = await actions.savePageProperty({
        pageId: definition.pageId, scope: definition.scope, name, type, expectedRevision,
        ...(definition.property === null ? {} : { propertyId: definition.property.id }),
      })
      if (accepted) setEditing(active => active === definition ? null : active)
      return accepted
    }} />
  return <section className={css.attributes} aria-label={t('page.properties')}>
    {inherited === undefined ? null : <>
      {!rowEditor && <p className={css.origin}>{t('property.inherited', {
        title: snapshot.pages.find(item => item.id === inherited.pageId)?.title ?? '',
      })}</p>}
      {fields(inherited.pageId, 'database', inherited.properties, inherited.revision)}
    </>}
    {schemaOnly ? own.map(property => <div className={css.definition} key={property.id}>
      <span><PropertyIcon type={property.type} />{property.name}</span><span>{t(`property.type.${property.type}`)}</span>
      <Menu portal compact dense listClassName={css.popover}
        open={menuProperty?.id === property.id} onClose={() => { setMenuProperty(null) }}
        anchor={<Button size="sm" variant="ghost" aria-label={t('property.actions', { name: property.name })}
          onClick={() => { setMenuProperty({ id: property.id, revision: ownRevision }) }}><IconEllipsisOutlineRegular /></Button>}
        items={[{ id: 'edit', label: t('property.edit'), icon: <IconEditOutlineRegular /> }, { id: 'remove', label: t('property.remove'), icon: <IconTrashOutlineRegular />, danger: true }]}
        onSelect={(id) => {
          setMenuProperty(null)
          if (id === 'edit' && menuProperty !== null) edit(page.id, 'database', own, property.id, menuProperty.revision)
          if (id === 'remove' && menuProperty !== null) void actions.removePageProperty({ pageId: page.id, scope: 'database', propertyId: property.id, expectedRevision: menuProperty.revision })
        }}
      />
    </div>) : rowEditor ? null : fields(page.id, 'page', own, ownRevision)}
    {schemaOnly ? <div className={css.schemaForm}>
      <h3>{t(editing === null ? 'property.add' : 'property.edit')}</h3>
      {definitionForm(editing ?? { pageId: page.id, scope: 'database', property: null, expectedRevision: ownRevision })}
      {editing !== null && <Button size="sm" onClick={() => { setEditing(null) }}>{t('confirm.cancel')}</Button>}
    </div> : !rowEditor && <Menu portal compact dense listClassName={css.popover}
      open={editing !== null} onClose={() => { setEditing(null) }}
      anchor={<Button size="sm" variant="ghost" onClick={() => {
        setEditing({ pageId: page.id, scope: ownScope, property: null, expectedRevision: ownRevision })
      }}><IconPlusOutlineRegular size={15} />{t('property.add')}</Button>}
    >
      {editing === null ? null : definitionForm(editing)}
    </Menu>}
  </section>
}

function DefinitionForm({ editing, inline, t, onSubmit }: {
  readonly editing: Edit
  readonly inline: boolean
  readonly t: SpaceTranslate
  readonly onSubmit: (name: string, type: Definition['type'], expectedRevision: number) => Promise<boolean>
}) {
  const [name, setName] = useState(editing.property?.name ?? '')
  const [type, setType] = useState<Definition['type']>(editing.property?.type ?? 'text')
  const [pending, setPending] = useState(false)
  const [choosingType, setChoosingType] = useState(false)
  const [query, setQuery] = useState('')
  const [baseRevision, setBaseRevision] = useState<number | null>(null)
  const selectType = (next: Definition['type']): void => {
    setBaseRevision(baseRevision ?? editing.expectedRevision)
    setType(next)
    setChoosingType(false)
  }
  const matchingTypes = TYPES.filter(value => `${value} ${t(`property.type.${value}`)}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <form className={css.form} data-inline={inline || undefined} onSubmit={(event) => {
    event.preventDefault()
    if (name.trim() === '' || pending) return
    setPending(true)
    void onSubmit(name.trim(), type, baseRevision ?? editing.expectedRevision).then((accepted) => {
      if (!accepted || !inline || editing.property !== null) return
      setName('')
      setType('text')
      setChoosingType(false)
      setBaseRevision(null)
    }).finally(() => { setPending(false) })
  }}>
    <label><span>{t('property.name')}</span>
      <Input autoFocus={!inline || editing.property !== null} required disabled={pending} value={name} aria-label={t('property.name')}
        onChange={(event) => { setBaseRevision(baseRevision ?? editing.expectedRevision); setName(event.target.value) }} />
    </label>
    <div className={css.typeRow}>
      <span>{t('property.type')}</span>
      <Button size="sm" variant="ghost" aria-label={t('property.type')} aria-expanded={choosingType} disabled={pending}
        onClick={() => { setChoosingType(!choosingType); setQuery('') }}>
        <PropertyIcon type={type} />{t(`property.type.${type}`)}<IconChevronDownOutlineRegular size={14} />
      </Button>
    </div>
    {choosingType ? <div className={css.typePicker}>
      <Input autoFocus value={query} aria-label={t('property.searchType')} placeholder={t('property.searchType')}
        onChange={(event) => { setQuery(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            const first = matchingTypes[0]
            if (first !== undefined) selectType(first)
          }
        }} />
      <div className={css.typeList} role={inline ? 'menu' : undefined} aria-label={inline ? t('property.type') : undefined}>
        {matchingTypes.map(value => <MenuItemButton key={value} icon={<PropertyIcon type={value} />}
          onSelect={() => { selectType(value) }}>
          <span className={css.typeLabel}>{t(`property.type.${value}`)}{type === value ? <IconCheckOutlineRegular size={14} /> : null}</span>
        </MenuItemButton>)}
        {matchingTypes.length === 0 ? <p className={css.empty}>{t('property.noTypes')}</p> : null}
      </div>
    </div> : null}
    <Button type="submit" size="sm" variant={inline ? 'primary' : 'ghost'} disabled={pending || name.trim() === ''}>
      {!inline && <IconPlusOutlineRegular size={15} />}{t(editing.property === null ? 'property.add' : 'property.apply')}
    </Button>
  </form>
}
