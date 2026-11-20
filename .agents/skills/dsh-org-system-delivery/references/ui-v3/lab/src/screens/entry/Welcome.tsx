/** A1: welcome window (three choices) and the own-API-key path (provider and model). Full window. */
import { useState, useSyncExternalStore } from 'react'
import { Button, Field, IconArrowRight, IconKey, IconUser, IconPlus, Notice, Select, TextInput, IconCheckCircle } from '../../ds/index.ts'
import { shared } from '../../shared.ts'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { actions } from '../../store/index.ts'
import { BASE_URLS, entry, type ModelEntry, type ProviderKind } from '../../store/domains/entry.ts'
import { ErrorNotice, Head, PasswordInput, SplitLayout } from './parts.tsx'
import './i18n.ts'
import css from './entry.module.css'

export function WelcomeScreen({ query }: ScreenProps) {
  const t = useT()
  const offline = useSyncExternalStore(shared.sim.subscribe, () => shared.sim.state.offline)
  const expired = query.get('expired') === '1'
  const signedOut = query.get('signedout') === '1'
  const choices = [
    { id: 'in', hue: 'indigo', icon: <IconUser size={20} />, title: t('entry.welcome.signIn'), body: t('entry.welcome.signInBody'), to: '/entry/sign-in', primary: true },
    { id: 'reg', hue: 'emerald', icon: <IconPlus size={20} />, title: t('entry.welcome.register'), body: t('entry.welcome.registerBody'), to: '/entry/sign-in?mode=register' },
    { id: 'key', hue: 'amber', icon: <IconKey size={20} />, title: t('entry.welcome.key'), body: t('entry.welcome.keyBody'), to: '/entry/key' },
  ]
  return (
    <SplitLayout>
      <Head title={t('entry.welcome.title')} sub={t('entry.welcome.sub')} />
      {offline && <Notice tone="warn" title={t('entry.welcome.offlineTitle')}>{t('entry.welcome.offlineBody')}</Notice>}
      {expired && <Notice tone="info" title={t('entry.welcome.expiredTitle')}>{t('entry.welcome.expiredBody')}</Notice>}
      {signedOut && <Notice tone="info" title={t('entry.welcome.signedOutTitle')}>{t('entry.welcome.signedOutBody')}</Notice>}
      <div className={css.choices} role="group" aria-label={t('entry.welcome.title')}>
        {choices.map((c) => (
          <button key={c.id} type="button" className={css.choice} data-primary={c.primary || undefined} style={{ '--hue': `var(--dsx-cat-${c.hue})`, '--hue-tint': `var(--dsx-cat-${c.hue}-tint)`, '--hue-text': `var(--dsx-cat-${c.hue}-text)` } as React.CSSProperties} disabled={offline && c.id !== 'key'} onClick={() => { navigate(c.to) }}>
            <span className={css.choiceIcon}>{c.icon}</span>
            <span className={css.choiceText}><span className={css.choiceTitle}>{c.title}</span><span className={css.choiceBody}>{c.body}</span></span>
            <span className={css.choiceArrow}><IconArrowRight size={16} /></span>
          </button>
        ))}
      </div>
      <p className={css.legal}>{t('entry.welcome.legal')}</p>
    </SplitLayout>
  )
}

const KINDS: ProviderKind[] = ['deepseek', 'openai', 'anthropic', 'openrouter', 'custom']

export function KeyScreen() {
  const t = useT()
  const [kind, setKind] = useState<ProviderKind>('deepseek')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [models, setModels] = useState<ModelEntry[] | null>(null)
  const [model, setModel] = useState('')
  const [manual, setManual] = useState('')
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const changeKind = (k: ProviderKind): void => { setKind(k); setModels(null); setErr(null); setModel('') }
  const test = async (): Promise<void> => {
    setBusy(true); setErr(null)
    try {
      const r = await actions.models.testConnection({ kind, baseUrl: kind === 'custom' ? baseUrl : BASE_URLS[kind], apiKey })
      setModels(r.models); setModel(r.models.find((m) => m.enabled)?.id ?? '')
    } catch (e) { setErr(e); setModels(null) } finally { setBusy(false) }
  }
  const ready = models !== null && (models.length > 0 ? model !== '' : manual.trim() !== '')
  const start = async (): Promise<void> => {
    if (!models) return
    const list = models.length > 0 ? models : [{ id: manual.trim(), label: manual.trim(), context: 32_000, enabled: true }]
    const id = models.length > 0 ? model : manual.trim()
    setBusy(true)
    try {
      await actions.models.saveProvider({ id: 'prov-own', name: t(`entry.key.preset.${kind}`), kind, baseUrl: kind === 'custom' ? baseUrl : BASE_URLS[kind], models: list, defaultModelId: id, apiKey })
      entry.set({ onboarding: { ...entry.state.onboarding, usingOwnKey: true, completed: false, step: 'welcome' } })
      navigate('/entry/onboarding')
    } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  return (
    <SplitLayout>
      <Head title={t('entry.key.title')} sub={t('entry.key.sub')} />
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void test() }} noValidate>
        <Field label={t('entry.key.provider')}><Select value={kind} onChange={(v) => { changeKind(v as ProviderKind) }} options={KINDS.map((k) => ({ value: k, label: t(`entry.key.preset.${k}`) }))} /></Field>
        {kind === 'custom' && <Field label={t('entry.key.baseUrl')} help={t('entry.key.baseUrlHelp')}><TextInput value={baseUrl} placeholder="https://" onChange={(e) => { setBaseUrl(e.target.value); setModels(null) }} /></Field>}
        <Field label={t('entry.key.apiKey')} help={t('entry.key.apiKeyHelp')}><PasswordInput value={apiKey} autoComplete="off" onChange={(v) => { setApiKey(v); setModels(null) }} /></Field>
        <ErrorNotice err={err} ns="entry.key.err" titleKey="entry.auth.errTitle" onRetry={() => { void test() }} />
        {models === null && <Button variant="primary" size="lg" loading={busy} type="submit">{busy ? t('entry.key.testing') : t('entry.key.test')}</Button>}
        {models !== null && (
          <>
            <Notice tone="success" title={models.length > 0 ? t('entry.key.ok', { n: models.length }) : t('entry.key.okManual')}><span /></Notice>
            {models.length > 0
              ? <Field label={t('entry.key.model')} help={t('entry.key.modelHelp')}><Select value={model} onChange={setModel} options={models.map((m) => ({ value: m.id, label: m.label }))} /></Field>
              : <Field label={t('entry.key.modelManual')} help={t('entry.key.modelManualHelp')}><TextInput value={manual} onChange={(e) => { setManual(e.target.value) }} /></Field>}
            <Button variant="primary" size="lg" disabled={!ready} loading={busy} icon={<IconCheckCircle size={16} />} onClick={() => { void start() }}>{t('entry.key.start')}</Button>
          </>
        )}
        <Button variant="ghost" onClick={() => { navigate('/entry/welcome') }}>{t('entry.back')}</Button>
      </form>
    </SplitLayout>
  )
}
