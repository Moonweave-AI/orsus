/** Define a database with its first columns and icon. */
import { useId, useRef, useState, type ReactNode } from 'react'
import { Button, IconPlusOutlineRegular, IconTrashOutlineRegular, Input, Sheet } from '@moonweaveai/cantilune-client-ui-primitives'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceLanding.module.css'

type PropertyType = Parameters<SpaceActions['createDatabaseDraft']>[1][number]['type']
const propertyTypes = ['text', 'number', 'select', 'multi-select', 'date', 'checkbox', 'person', 'url'] as const satisfies readonly PropertyType[]
const icons = ['🗂️', '🗺️', '🎙️', '📊', '🧾', '🧪'] as const
type PropertyDraft = { id: string; name: string; type: PropertyType }

/**
 * Collect a database name, icon and initial columns; retries of the same input reuse one request identity.
 * @param props - localized copy, the creation command and dismissal.
 * @returns the definition sheet.
 */
export function SpaceDatabaseDefine({ t, create, onClose }: {
  readonly t: SpaceTranslate
  readonly create: SpaceActions['createDatabaseDraft']
  readonly onClose: () => void
}): ReactNode {
  const form = useId()
  const [title, setTitle] = useState('')
  const [icon, setIcon] = useState<string>(icons[0])
  const [properties, setProperties] = useState<PropertyDraft[]>(() => [{ id: randomUUID(), name: '', type: 'select' }])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef(false)
  const request = useRef<{ fingerprint: string; id: string }>()
  const updateProperty = (id: string, patch: Partial<Pick<PropertyDraft, 'name' | 'type'>>): void => {
    setProperties(items => items.map(item => item.id === id ? { ...item, ...patch } : item))
  }
  const submit = async (): Promise<void> => {
    if (pending.current || !title.trim()) return
    const definitions = properties.filter(property => property.name.trim()).map(({ name, type }) => ({ name: name.trim(), type }))
    const fingerprint = JSON.stringify([title.trim(), icon, definitions])
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: randomUUID() }
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      if (!await create(title.trim(), definitions, t('view.table'), request.current.id, icon)) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <Sheet open title={t('space.defineDatabase')} description={t('space.defineDatabaseHelp')}
    closeLabel={t('confirm.cancel')} onClose={() => { if (!pending.current) onClose() }}
    footer={<><Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
      <Button type="submit" form={form} size="sm" variant="accent" disabled={busy || !title.trim()}>{t('create.action')}</Button></>}>
    <form className={css.settingsForm} id={form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      {failed && <p className={css.error} role="alert">{t('space.actionError')}</p>}
      <label htmlFor={`${form}-title`}>{t('space.databaseName')}</label>
      <Input data-modal-autofocus id={`${form}-title`} value={title} onChange={(event) => { setTitle(event.target.value) }} required
        maxLength={300} disabled={busy} />
      <label htmlFor={`${form}-icon`}>{t('space.databaseIcon')}</label>
      <select className={css.defineSelect} id={`${form}-icon`} value={icon} disabled={busy}
        onChange={(event) => { setIcon(event.target.value) }}>
        {icons.map(value => <option key={value} value={value}>{value}</option>)}
      </select>
      <fieldset className={css.databaseProperties} disabled={busy}>
        <legend>{t('space.databaseProperties')}</legend>
        {properties.map(property => <div className={css.databaseProperty} key={property.id}>
          <Input aria-label={t('property.name')} placeholder={t('property.name')} maxLength={120} value={property.name}
            onChange={(event) => { updateProperty(property.id, { name: event.target.value }) }} />
          <select className={css.defineSelect} aria-label={t('property.type')} value={property.type} onChange={(event) => {
            updateProperty(property.id, { type: event.target.value as PropertyType })
          }}>{propertyTypes.map(type => <option key={type} value={type}>{t(`property.type.${type}`)}</option>)}</select>
          <Button size="sm" variant="ghost" aria-label={t('space.removeProperty')} icon={<IconTrashOutlineRegular size={16} />}
            onClick={() => { setProperties(items => items.filter(item => item.id !== property.id)) }} />
        </div>)}
        <Button size="sm" variant="ghost" icon={<IconPlusOutlineRegular size={15} />} onClick={() => {
          setProperties(items => [...items, { id: randomUUID(), name: '', type: 'text' }])
        }}>{t('property.add')}</Button>
      </fieldset>
    </form>
  </Sheet>
}
