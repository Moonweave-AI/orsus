/** H1 models: provider list, add/edit provider sheet (preset, base URL, API key, test, model list), default model. */
import { useState } from 'react'
import { Button, ConflictNotice, EmptyState, Field, IconCheck, IconPlus, IconTrash, Notice, Select, Sheet, StatusChip, Switch, TextInput, toast, confirm } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { actions, store, useStore, isRemoteError } from '../../store/index.ts'
import { BASE_URLS, useEntry, type ModelEntry, type Provider, type ProviderKind } from '../../store/domains/entry.ts'
import { ErrorNotice, PasswordInput } from '../entry/parts.tsx'
import { Group, Rows, useAutosave } from './frame.tsx'
import '../entry/i18n.ts'
import './i18n.ts'
import css from './settings.module.css'

const PROV_HUE: Record<string, string> = { openai: 'emerald', anthropic: 'orange', deepseek: 'sky', openrouter: 'violet', custom: 'slate', cantilune: 'indigo' }
const KINDS: ProviderKind[] = ['openai', 'anthropic', 'deepseek', 'openrouter', 'custom']

function ProviderSheet({ open, provider, onClose }: { open: boolean; provider: Provider | null; onClose: () => void }) {
  const t = useT()
  const init = (): { kind: ProviderKind; name: string; baseUrl: string; models: ModelEntry[]; def: string | null } => ({ kind: provider?.kind ?? 'openai', name: provider?.name ?? '', baseUrl: provider?.baseUrl ?? BASE_URLS.openai, models: provider?.models ?? [], def: provider?.defaultModelId ?? null })
  const [f, setF] = useState(init)
  const [key, setKey] = useState('')
  const [touched, setTouched] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [ok, setOk] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [rev] = useState(provider?.revision)
  const set = (p: Partial<typeof f>): void => { setF({ ...f, ...p }) }
  const managed = f.kind === 'cantilune'
  const pickKind = (k: ProviderKind): void => { setOk(false); set({ kind: k, baseUrl: BASE_URLS[k], name: f.name || t(`entry.key.preset.${k}`), models: [], def: null }) }
  const test = async (): Promise<void> => {
    setTesting(true); setErr(null); setOk(false)
    try {
      const r = await actions.models.testConnection({ kind: f.kind, baseUrl: f.baseUrl, apiKey: key || (provider?.keyTail ? 'stored' : '') })
      setOk(true); set({ models: r.models.length ? r.models : f.models, def: f.def ?? r.models.find((m) => m.enabled)?.id ?? null })
    } catch (e) { setErr(e) } finally { setTesting(false) }
  }
  const save = async (force = false): Promise<void> => {
    setTouched(true)
    if (f.name.trim() === '') return
    setBusy(true); setErr(null)
    try {
      await actions.models.saveProvider({ id: provider?.id ?? `prov-${Date.now().toString(36)}`, name: f.name, kind: f.kind, baseUrl: f.baseUrl, models: f.models, defaultModelId: f.def, ...(key ? { apiKey: key } : {}) }, force ? undefined : rev)
      toast({ title: t('settings.m.saved'), tone: 'success' }); onClose()
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(true); else setErr(e) } finally { setBusy(false) }
  }
  const editModel = (i: number, p: Partial<ModelEntry>): void => { set({ models: f.models.map((m, j) => (j === i ? { ...m, ...p } : m)) }) }
  return (
    <Sheet open={open} onClose={onClose} title={provider ? t('settings.m.sheetEdit', { name: provider.name }) : t('settings.m.sheetNew')} width={520}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void save() }}>{t('settings.m.saveProvider')}</Button></>}>
      <div className={css.sheetBody}>
        {conflict && <ConflictNotice onReload={() => { clearForcedState(); onClose() }} onKeepMine={() => { setConflict(false); void save(true) }} title={t('settings.m.conflictTitle')} body={t('settings.m.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} />}
        {!provider && <Field label={t('settings.m.preset')}><Select value={f.kind} onChange={(v) => { pickKind(v as ProviderKind) }} options={KINDS.map((k) => ({ value: k, label: t(`entry.key.preset.${k}`) }))} /></Field>}
        <Field label={t('settings.m.name')} required error={touched && f.name.trim() === '' ? t('settings.m.nameError') : undefined}><TextInput value={f.name} onChange={(e) => { set({ name: e.target.value }) }} /></Field>
        {!managed && <Field label={t('settings.m.baseUrl')}><TextInput value={f.baseUrl} disabled={f.kind !== 'custom'} onChange={(e) => { set({ baseUrl: e.target.value }) }} /></Field>}
        {!managed && <Field label={t('settings.m.apiKey')} help={provider?.keyTail ? t('settings.m.keyStored', { tail: provider.keyTail }) : undefined}><PasswordInput value={key} autoComplete="off" onChange={(v) => { setKey(v); setOk(false) }} /></Field>}
        <ErrorNotice err={err} ns="settings.m.err" titleKey="entry.auth.errTitle" />
        {!managed && <div><Button loading={testing} icon={ok ? <IconCheck size={14} /> : undefined} onClick={() => { void test() }}>{testing ? t('settings.m.testing') : ok ? t('settings.m.fetched') : t('settings.m.test')}</Button></div>}
        <Group title={t('settings.m.modelList')} desc={t('settings.m.modelListDesc')} actions={<Button size="sm" icon={<IconPlus size={14} />} onClick={() => { set({ models: [...f.models, { id: `model-${f.models.length + 1}`, label: `model-${f.models.length + 1}`, context: 32000, enabled: true }] }) }}>{t('settings.m.addModel')}</Button>}>
          {f.models.length === 0 ? <Notice tone="info">{t('settings.m.noModels')}</Notice> : (
            <Rows>
              {f.models.map((m, i) => (
                <div key={i} className={css.modelRow}>
                  <TextInput aria-label={t('settings.m.modelId')} value={m.label} onChange={(e) => { editModel(i, { label: e.target.value, id: e.target.value.toLowerCase().replace(/\s+/g, '-') }) }} />
                  <TextInput aria-label={t('settings.m.context')} inputMode="numeric" value={String(m.context)} onChange={(e) => { editModel(i, { context: Number(e.target.value.replace(/\D/g, '')) || 0 }) }} />
                  <Switch hideLabel label={`${m.label} ${t('settings.m.enabled')}`} checked={m.enabled} onChange={(v) => { editModel(i, { enabled: v }) }} />
                  <Button variant="ghost" size="sm" iconOnly aria-label={t('settings.m.removeModel')} icon={<IconTrash size={14} />} onClick={() => { set({ models: f.models.filter((_, j) => j !== i), def: f.def === m.id ? null : f.def }) }} />
                </div>
              ))}
            </Rows>
          )}
        </Group>
        {f.models.some((m) => m.enabled) && <Field label={t('settings.m.defaultModel')}><Select value={f.def ?? ''} onChange={(v) => { set({ def: v }) }} options={f.models.filter((m) => m.enabled).map((m) => ({ value: m.id, label: m.label }))} /></Field>}
      </div>
    </Sheet>
  )
}

export function ModelsSection() {
  const t = useT()
  const providers = useEntry((s) => s.providers)
  const account = useStore((s) => s.account)
  const defaultModel = useStore((s) => s.settings.defaultModel)
  const [edit, setEdit] = useState<Provider | 'new' | null>(null)
  const [save, run] = useAutosave()
  const canEdit = store.hasMethod('settings.update')
  const remove = (p: Provider): void => {
    void confirm({ title: t('settings.m.removeTitle', { name: p.name }), body: t('settings.m.removeBody'), confirmLabel: t('settings.m.remove'), tone: 'danger' }).then((ok) => {
      if (!ok) return
      run(async () => { await actions.models.removeProvider(p.id); toast({ title: t('settings.m.removed', { name: p.name }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.models.restoreProvider(p) } } }) })
    })
  }
  return (
    <StateGate isEmpty={providers.length === 0} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
      empty={<EmptyState illustration="automations" title={t('settings.m.empty')} body={t('settings.m.emptyBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setEdit('new') }}>{t('settings.m.add')}</Button>} />}>
      <Group title={t('settings.m.providers')} desc={t('settings.m.providersDesc')} save={save} actions={<Button variant="primary" size="sm" icon={<IconPlus size={14} />} disabled={!canEdit} onClick={() => { setEdit('new') }}>{t('settings.m.add')}</Button>}>
        <Rows>
          {providers.map((p) => {
            const def = p.models.find((m) => m.id === p.defaultModelId)
            const managed = p.kind === 'cantilune'
            return (
              <div key={p.id} className={css.provRow}>
                <span className={css.provIcon} aria-hidden="true" style={{ '--hue': `var(--dsx-cat-${PROV_HUE[p.kind] ?? 'slate'})` } as React.CSSProperties}>{p.name.charAt(0)}</span>
                <div className={css.provText}>
                  <b>{p.name} {def && defaultModel === def.label && <StatusChip status="done" label={t('settings.m.default')} />}</b>
                  <span>{managed ? (account ? t('settings.m.managed') : t('settings.m.needsAccount')) : `${p.keyTail ? t('settings.m.key', { tail: p.keyTail }) + ' · ' : ''}${t('settings.m.models', { n: p.models.filter((m) => m.enabled).length })}`}{def ? ` · ${def.label}` : ''}</span>
                </div>
                <div className={css.provActs}>
                  {def && defaultModel !== def.label && <Button size="sm" variant="ghost" onClick={() => { run(() => actions.models.setDefault(p.id, def.id).then(() => { toast({ title: t('settings.m.defaultSet', { name: def.label }), tone: 'success' }) })) }}>{t('settings.m.setDefault')}</Button>}
                  <Button size="sm" variant="ghost" onClick={() => { setEdit(p) }}>{t('settings.m.edit')}</Button>
                  {managed ? <span className={css.provPad} aria-hidden="true" /> : <Button size="sm" variant="ghost" iconOnly aria-label={t('settings.m.remove')} icon={<IconTrash size={14} />} onClick={() => { remove(p) }} />}
                </div>
              </div>
            )
          })}
        </Rows>
      </Group>
      {edit && <ProviderSheet key={edit === 'new' ? 'new' : edit.id} open provider={edit === 'new' ? null : edit} onClose={() => { setEdit(null) }} />}
    </StateGate>
  )
}
